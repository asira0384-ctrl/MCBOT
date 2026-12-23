const stamp = () => new Date().toISOString().slice(11, 19);
export const log = {
  info: (...a: unknown[]) => console.log(stamp(), ...a),
  warn: (...a: unknown[]) => console.warn(stamp(), '[注意]', ...a),
  error: (msg: string, e?: unknown) =>
    console.error(stamp(), '[エラー]', msg, e instanceof Error ? e.message : (e ?? '')),
};
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
