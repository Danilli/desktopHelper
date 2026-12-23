# Reactions

`configs/reactions.json` defines what a click, a pat, or an action button does to her face, motion, and speech bubble, locally and without a backend turn.

The file is validated at load and hot-reloaded. A file with any error is refused and the previous valid version stays live. The Settings › Движения page edits the same rules through `user.json` ([Helper user overrides](configuration.md#helper-user-overrides)).

## File shape

| Key | Meaning |
| --- | --- |
| `version` | `1` |
| `limits` | Timing caps: `default_cooldown_ms` (`250`), `replica_cooldown_ms` (`3000`), `emotion_hold_ms` (`2600`), `max_counters` (`32`) |
| `charge` | Hidden pat-streak counter: `enabled`, `sources` (`["pat","action:pat"]`), `threshold` (`3`), `decay_ms` (`60000`), `reset_on` (`["panic"]`). Not editable in the UI |
| `zones` | Body zones a click can land in, one to sixteen entries |
| `rules` | Reaction rules, in file order |
| `fallback` | Optional effect when no rule matches (`{"emotion":{"id":"neutral"}}` in the shipped file) |

`limits` and `charge` are filled from defaults when the file leaves them out. An unknown key fails validation.

## Zones

Each zone has an `id`, a `hit_priority` (an integer, higher wins), and one to twelve `shapes`. Zones are tested in descending `hit_priority`; a tie keeps file order. The first zone with a matching shape wins.

Normalized shapes live in the character's silhouette box from `0` to `1`, with x left to right and y top to bottom.

| Shape | Fields |
| --- | --- |
| `polygon` | `points`: 3 to 128 `[x, y]` pairs |
| `rect` | `x`, `y`, `w`, `h`, normalized |
| `circle` | `r` in `(0, 0.5]`, and `at`: a bone name or a normalized `[x, y]` center |

A bone circle uses `r` times the character's screen height in points. The bone names are `head`, `chest`, `hips`, `leftHand`, `rightHand`, `leftLowerLeg`, `rightLowerLeg`, `leftFoot`, `rightFoot`. Without a silhouette box, only bone circles can match.

The shipped file defines six zones: `head`, `shoulders`, `chest`, `hands`, `hips`, `legs`. `hands` carries four polygons (left and right hand); `shoulders` carries two.

## Rules

A rule has `id` (lowercase, matches `^[a-z][a-z0-9_.]{0,39}$`), `when`, optional `priority`, `cooldown_ms`, `once`, and required `do`.

| `when` field | Meaning |
| --- | --- |
| `trigger` | One of `tap`, `pat`, `pat_end`, `action`, or a list of them |
| `zone` | Optional zone id or list; matches the event's zone |
| `action` | Optional action id or list: `encourage`, `pat`, `praise`, `rest`, `call`, `stop_turn`, `stop` |
| `condition` | Optional boolean expression ([Condition grammar](#condition-grammar)) |

An event picks candidates whose trigger, zone, and action match. It drops a rule that is on cooldown, already fired with `once`, or whose condition is false. The highest `priority` wins, and file order breaks a tie. Exactly one rule runs per event.

`do` holds any of these effect fields:

| Field | Value |
| --- | --- |
| `emotion` | `{"id": "<emotion>"}` or `{"random": [{"id", "weight"}]}` |
| `motion` | `{"id": "<motion id>"}` or `{"random": [{"id", "weight"}]}`, checked against the active catalog |
| `replica` | `null` (stay silent), `{"text": "..."}`, or `{"random": [{"text", "weight"}]}` |
| `hold_ms` | How long the emotion holds before it relaxes |
| `charge` | Delta to the hidden pat counter, for example `-3` |
| `counters` | Named counters incremented by the effect |
| `force` | Play even when the same motion is already current |

The ten emotions are `neutral`, `happy`, `angry`, `sad`, `relaxed`, `surprised`, `thinking`, `curious`, `sleepy`, and `embarrassed`. A weighted random list holds one to ten entries with positive weights.

When no candidate matches, `fallback` runs if set; otherwise nothing plays, and the engine logs `reaction_unmatched` at debug level.

## Condition grammar

A condition is a boolean expression in `rule.when.condition`, evaluated once per event before the effect. A parse or type error invalidates the whole file.

```text
expr       = or EOF
or         = and { "or" and }
and        = not { "and" not }
not        = "not" not | primary
primary    = "(" or ")" | comparison
comparison = operand comp_op operand
comp_op    = "==" | "!=" | "<" | "<=" | ">" | ">=" | "in" | "not in" | "matches"
operand    = literal | ref | call
call       = ident "(" [ operand { "," operand } ] ")"
ref        = ident { "." ident }
literal    = number | string | "true" | "false" | "null" | list
list       = "[" [ literal { "," literal } ] "]"
```

Precedence is comparison, then `not`, then `and`, then `or`. Parentheses group as usual. Strings use double quotes with JSON escaping.

These references are allowed; any other name fails validation:

| Reference | Type | Meaning |
| --- | --- | --- |
| `status` | string | Current helper state (`idle`, `thinking`, `reading`, `typing`, `running`, `waiting_confirmation`, `success`, `error`, `stopped`, `offline`) |
| `turn_active` | bool | Whether a helper turn is running |
| `pending` | number | Actions waiting for confirmation |
| `panic` | bool | STOP is on |
| `offline` | bool | LenHub or LenExec is unreachable |
| `charge` | number | Hidden pat charge, from `0` to `threshold` |
| `state_age_ms` | number | Milliseconds in the current state |
| `zone` | string or null | Event zone |
| `action` | string or null | Action id |
| `trigger` | string | `tap`, `pat`, `pat_end`, or `action` |
| `now` | number | Epoch milliseconds |
| `hour` | number | Local hour, `0` to `23` |
| `weekday` | number | `1` is Monday, `7` is Sunday |
| `counters.<name>` | number | Counter from `do.counters`, `0` when never set |

The functions are `count(key)`, `recent(key, window_ms)`, `since_last(key)`, `chance(p)` (with `0 <= p <= 1`), and `min(a, b)`, `max(a, b)`, `abs(a)`.

An event key is `"any"`, `"user"`, `"tap"`, `"pat"`, `"pat_end"`, `"tap.<zone>"` (such as `"tap.head"`), or `"action.<id>"`. An unknown key fails validation.

Operators compare values of the same type with `==` and `!=`. Ordering works on numbers only. `in` and `not in` test a list literal. `matches` tests a string against a regular expression literal of up to 80 characters.

A condition holds at most 500 characters, a nesting depth of 16, and 200 nodes.

Examples:

```text
status != "stopped" and not panic
hour >= 23 and status == "idle"
charge >= 3
recent("tap.legs", 4000) >= 1
count("action.praise") >= 4 and recent("action.praise", 60000) >= 3
zone == "head" and chance(0.25)
```

## Settings › Движения cards

The Движения page shows the shipped rules as fourteen cards. A `pat.*` rule and its `action.pat.*` twin with the same condition and effect collapse into one card that writes both ids.

| Card | Rule ids | Trigger |
| --- | --- | --- |
| Голова | `tap.head` | Click on the head |
| Плечи | `tap.shoulders` | Click on the shoulders |
| Грудь | `tap.chest` | Click on the chest |
| Бёдра | `tap.hips` | Click on the hips |
| Руки | `tap.hands.shy` | Click on a hand, when `status == "idle"` |
| Ноги | `tap.legs` | Click on the legs |
| Ноги · повторный клик | `tap.legs.ticklish` | Another leg click within 4 s |
| Ночью | `tap.late` | Click after 23:00, when `status == "idle"` |
| Подбодрить | `action.encourage` | Action `encourage` |
| Погладить | `pat.default`, `action.pat.default` | A head pat or action `pat` |
| Погладить · 3-й раз | `pat.dance`, `action.pat.dance` | A pat with `charge >= 3` |
| Похвалить | `action.praise` | Action `praise` |
| Похвалить · перебор | `action.praise.shy` | Action `praise`, four or more in total and three in a minute |
| Отдохнуть | `action.rest` | Action `rest` |

The hidden pat charge adds one on each pat and on each `pat` action, and decays after `decay_ms`. A panic resets it. The Движения page does not show it.

## Runtime behaviour

A tap or pat with reactions enabled is local: no backend turn fires. Four clicks within `spam_window_ms` are boredom instead, and send `tap_bored`. A completed head pat still sends the `head_pat` cue once per minute.

While she sits or peeks on a window, a reaction plays its emotion and replica but not its motion, so the perch pose stays. While she dances, only the face changes. A panic stops every reaction.
