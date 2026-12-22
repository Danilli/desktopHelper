/** Window-side listener for the dances window's `dances:hide` event (Esc). */
export async function listenDancesHide(hide: () => void | Promise<void>): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen("dances:hide", () => {
    void Promise.resolve(hide());
  });
}
