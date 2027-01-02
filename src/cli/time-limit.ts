/**
 * How long `orca-ensemble` waits for the plugin's answer, in ms: as long as `--timeout` or `--wait` asks (`--wait 900` or
 * `--wait=900`), else 540 s, and two minutes longer, so the plugin is the one to say that it still works.
 */
export function timeLimit(args: readonly string[]): number {
  const valueOf = (flag: string) => {
    const at = args.findIndex((item) => item === flag || item.startsWith(`${flag}=`));
    if (at < 0) return Number.NaN;
    return Number(args[at] === flag ? args[at + 1] : args[at]!.slice(flag.length + 1));
  };
  const asked = [valueOf("--timeout"), valueOf("--wait")].find((seconds) => Number.isFinite(seconds) && seconds > 0) ?? 540;
  return (asked + 120) * 1000;
}
