/**
 * Local replica in the existing speech bubble. Uses only the bubble's public surface
 * (begin/push/end); nothing goes to the chat transport, the history or the backend.
 */
import type { SpeechBubble } from "../../../ui/message/speech-bubble";

export type LocalSpeechBubble = Pick<SpeechBubble, "beginSpeech" | "pushSpeech" | "endSpeech">;

export function createLocalSpeech(bubble: LocalSpeechBubble): (text: string, ms: number) => void {
  return (text) => {
    // The bubble's own dwell (--yui-dwell) fades the line; `ms` is advisory for fakes in tests.
    bubble.beginSpeech();
    bubble.pushSpeech(text);
    bubble.endSpeech();
  };
}
