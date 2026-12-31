import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../../ui/i18n";
import { buildEntries, pathStem, stemToName } from "./dance-scanner";

afterEach(() => {
  setLocale("en");
});

describe("stemToName", () => {
  it("converts underscores and hyphens to spaces and title-cases", () => {
    expect(stemToName("male_break_dance")).toBe("Male Break Dance");
    expect(stemToName("bboy-uprock")).toBe("Bboy Uprock");
    expect(stemToName("WaveDance")).toBe("WaveDance");
  });
});

describe("pathStem", () => {
  it("extracts stem from posix path", () => {
    expect(pathStem("/dances/Backflip.vrma")).toBe("Backflip");
  });
  it("extracts stem from windows path", () => {
    expect(pathStem("C:\\dances\\Wave Dance.vrma")).toBe("Wave Dance");
  });
  it("handles name with no extension", () => {
    expect(pathStem("nodot")).toBe("nodot");
  });
});

describe("buildEntries", () => {
  it("pairs vrma with audio by stem", () => {
    const result = {
      folder: "/dances",
      vrmaFiles: ["/dances/Backflip.vrma", "/dances/Wave.vrma"],
      audioFiles: ["/dances/Wave.mp3"],
    };
    const entries = buildEntries(result);
    expect(entries).toHaveLength(2);
    expect(entries[0]!.audioPath).toBeNull();
    expect(entries[1]!.audioPath).toBe("/dances/Wave.mp3");
  });

  it("sets sensible display name", () => {
    const result = {
      folder: "/d",
      vrmaFiles: ["/d/Male_Breakdance.vrma"],
      audioFiles: [],
    };
    expect(buildEntries(result)[0]!.name).toBe("Male Breakdance");
  });

  it("audio absent leaves audioPath null", () => {
    const result = {
      folder: "/d",
      vrmaFiles: ["/d/Solo.vrma"],
      audioFiles: [],
    };
    expect(buildEntries(result)[0]!.audioPath).toBeNull();
  });

  it("matches ogg as well as mp3", () => {
    const result = {
      folder: "/d",
      vrmaFiles: ["/d/Jazz.vrma"],
      audioFiles: ["/d/Jazz.ogg"],
    };
    expect(buildEntries(result)[0]!.audioPath).toBe("/d/Jazz.ogg");
  });

  it("uses localized §5.7 names for builtins and §5.7 durations as fallback", () => {
    setLocale("ru");
    const entries = buildEntries({
      folder: "/d",
      vrmaFiles: [
        "C:\\Program Files\\YUI\\motions\\dance_03.vrma",
        "C:\\Program Files\\YUI\\motions\\dance_09.vrma",
        "C:\\Program Files\\YUI\\motions\\dance_12.vrma",
      ],
      audioFiles: [],
    });
    expect(entries.map((e) => e.name)).toEqual([
      "Танец 03 · Спокойный",
      "Танец 09 · Ритмичный",
      "Танец 12 · Быстрый",
    ]);
    expect(entries[0]!.clipDurationS).toBeCloseTo(3.8, 2);
    expect(entries.filter((e) => e.name.toLocaleLowerCase().includes("быстрый"))).toHaveLength(1);
  });

  it.each([
    ["en" as const, ["Dance 03 · Calm", "Dance 09 · Rhythmic", "Dance 12 · Fast"]],
    ["ja" as const, ["ダンス 03 · 穏やか", "ダンス 09 · リズミック", "ダンス 12 · ファスト"]],
    ["ko" as const, ["댄스 03 · 차분한", "댄스 09 · 리드미컬", "댄스 12 · 빠른"]],
  ])("localizes builtin names in %s", (locale, expected) => {
    setLocale(locale);
    const entries = buildEntries({
      folder: "/d",
      vrmaFiles: ["/motions/dance_03.vrma", "/motions/dance_09.vrma", "/motions/dance_12.vrma"],
      audioFiles: [],
    });
    expect(entries.map((e) => e.name)).toEqual(expected);
  });

  it("a user file shadows the bundled dance with the same stem (AC-67)", () => {
    const entries = buildEntries({
      folder: "C:\\Users\\u\\AppData\\Roaming\\com.yui.desktop\\dances",
      vrmaFiles: [
        "C:\\Users\\u\\AppData\\Roaming\\com.yui.desktop\\dances\\dance_01.vrma",
        "C:\\Program Files\\YUI\\motions\\dance_01.vrma",
        "C:\\Program Files\\YUI\\motions\\dance_02.vrma",
      ],
      audioFiles: [],
    });
    expect(entries).toHaveLength(2);
    expect(entries[0]!.id).toBe("user:dance_01");
    expect(entries[0]!.name).toBe("Dance 01");
    expect(entries.some((e) => e.id === "builtin:dance_01")).toBe(false);
    expect(entries[1]!.id).toBe("builtin:dance_02");
  });

  it("sorts users by ru name before builtins by number and keeps pairing local", () => {
    const entries = buildEntries({
      folder: "/d",
      vrmaFiles: [
        "/motions/dance_10.vrma",
        "/d/Яблоко.vrma",
        "/d/Ёлка.vrma",
        "/motions/dance_02.vrma",
      ],
      audioFiles: ["/other/Ёлка.mp3", "/d/ёлка.mp3"],
    });
    expect(entries.map((e) => e.id)).toEqual([
      "user:Ёлка",
      "user:Яблоко",
      "builtin:dance_02",
      "builtin:dance_10",
    ]);
    expect(entries[0]!.audioPath).toBe("/d/ёлка.mp3");
  });

  it("prefers mp3 over ogg and ignores audio in another folder", () => {
    const entries = buildEntries({
      folder: "/d",
      vrmaFiles: ["/d/X.vrma"],
      audioFiles: ["/d/X.ogg", "/d/X.mp3", "/other/X.mp3"],
    });
    expect(entries[0]!.audioPath).toBe("/d/X.mp3");
  });
});
