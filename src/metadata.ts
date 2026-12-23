// What a STEP file says about a part besides its shape. Read by `src-tauri/loader/src/step/meta.rs`.

export interface Property {
  kind: "material" | "user" | "validation";
  name: string;
  value: string;
}

export interface Product {
  id: string | null;
  name: string | null;
  description: string | null;
  revision: string | null;
  properties: Property[];
}

export interface BodyInfo {
  layers: string[];
  properties: Property[];
}

export interface Section {
  title: string;
  rows: [string, string][];
}

const TITLES: [Property["kind"], string][] = [
  ["material", "Material"],
  ["user", "Properties"],
  ["validation", "Measured by the CAD system"],
];

/**
 * What to list for a part; `title` is the name that is already showing. `whole`
 * is false for one body of a part with several, which then is not what the CAD
 * system measured for the part.
 */
export function sections(title: string, product: Product | null, body: BodyInfo | null, whole: boolean): Section[] {
  const about: [string, string | null | undefined][] = [
    ["Part", product?.name],
    ["Part number", product?.id],
    ["Description", product?.description],
    ["Revision", product?.revision],
    ["Layer", body?.layers.join(", ")],
  ];
  // Many exporters repeat the name as the number and the description.
  const seen = new Set([title]);
  const rows = about.filter((r): r is [string, string] => {
    if (!r[1] || seen.has(r[1])) return false;
    if (r[0] !== "Revision" && r[0] !== "Layer") seen.add(r[1]);
    return true;
  });
  const own = body?.properties ?? [];
  const measured = own.some((p) => p.kind === "validation");
  const rest = (product?.properties ?? []).filter(
    (p) => (p.kind !== "validation" || (whole && !measured)) && !own.some((o) => o.name === p.name && o.value === p.value),
  );
  const properties = [...own, ...rest];
  return [
    { title: "Product", rows },
    ...TITLES.map(([kind, title]) => ({
      title,
      rows: properties.filter((p) => p.kind === kind).map((p): [string, string] => [p.name, p.value]),
    })),
  ].filter((s) => s.rows.length);
}
