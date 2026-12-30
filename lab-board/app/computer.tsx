import type { Build, Component } from '../lib/db';

type Status = Build['parts'][number]['status'];
const LAYER: Record<string, string> = { 'PSU-750': 'psu', 'SSD-1TB': 'ssd1', 'SSD-2TB': 'ssd2', 'SSD-4TB': 'ssd4', 'GPU-MID': 'gpu-mid', 'GPU-HIGH': 'gpu-high', 'COOL-LIQ': 'liquid' };

/** The computer that was ordered, from see-through layers. A part that did not arrive yet is dim. The list of parts says the same in words. */
export function Computer({ build, components }: { build: Pick<Build, 'base_name' | 'parts'>; components: Map<string, Component> }) {
  const base = components.get(build.base_name);
  const own: Status = build.parts.find((p) => p.name === build.base_name)?.status ?? 'arrived';
  const has = new Map<string, Status>((base?.included ?? []).map((code) => [code, own]));
  let extra = 0, stick = 16, extraStatus: Status = own;
  for (const p of build.parts) {
    const c = components.get(p.name);
    if (!c || p.name === build.base_name) continue;
    if (c.ram_gb) { extra += p.qty; stick = c.ram_gb; extraStatus = p.status; } else has.set(c.code, p.status);
  }
  if (has.has('GPU-HIGH')) has.delete('GPU-MID');
  const cooling = has.has('COOL-LIQ') ? '-liquid' : '';
  const sticks = Math.min(8, Math.max(1, Math.round((base?.ram_gb ?? stick) / stick)));
  const layers: [string, Status][] = Object.entries(LAYER).flatMap(([code, layer]) => (has.has(code) ? [[layer, has.get(code)!] as [string, Status]] : []));
  if (extra) layers.push([`ram${Math.min(8, sticks + extra)}${cooling}`, extraStatus]);
  layers.push([`ram${sticks}${cooling}`, own]);
  return (
    <div className="computer" aria-hidden="true">
      <img src="/3d/pc-base.webp" alt="" width={720} height={600} data-status={own} />
      {layers.map(([layer, status]) => <img key={layer} src={`/3d/pc-${layer}.webp`} alt="" width={720} height={600} data-status={status} />)}
    </div>
  );
}
