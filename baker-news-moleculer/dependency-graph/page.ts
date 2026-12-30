// Runs in the browser. build.ts removes the types and puts this into page.html, so it can import only types.
import type { PageData } from "./build.ts";
import type { Link } from "./code.ts";

declare const data: PageData;

{
  // The columns from left to right, so that most arrows point to the right. A folder that is not here goes to the column
  // of the closest folder above it, so a new service or folder needs no change here.
  const COLUMNS = [
    ["web/src/routes", "web/src", "web"],
    ["web/src/components", "web/console"],
    ["web/src/server", "lab", "hotspots", "dependency-graph"],
    ["services"],
    ["db", "messages", "."],
  ];
  const COLUMN_STEP = 244;
  const FILE_WIDTH = 178;
  const ROW_HEIGHT = 29;
  const MAX_LABEL = 24; // letters that fit in a box

  const element = <Type extends Element = HTMLInputElement>(id: string) =>
    document.getElementById(id) as unknown as Type;
  const escape = (text: string) => text.replace(/[&<>"]/g, (letter) => `&#${letter.charCodeAt(0)};`);
  const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? "" : "s"}`;
  const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0)) || ".";
  const tests = new Set(data.tests);
  const isTest = (path: string) => tests.has(path);
  const isImport = ({ kind }: Link) => kind === "import" || kind === "type import";
  const styleOf = ({ kind }: Link) => (kind === "import" ? "import" : kind === "type import" ? "type" : "run");

  const show = { import: "show-import", type: "show-type", run: "show-run" };
  const testsBox = element("show-tests");
  const find = element("find");
  const graph = element<SVGSVGElement>("graph");
  const details = element<HTMLElement>("details");
  let picked: string | undefined;

  function columnOf(folder: string): number {
    const column = COLUMNS.findIndex((folders) => folders.includes(folder));
    return column >= 0 ? column : columnOf(folderOf(folder));
  }

  type Box = { title: string; x: number; y: number; height: number };
  /** Decides where each file goes. */
  function layOut() {
    const files = new Map<string, { x: number; y: number; label: string }>();
    const folders: Box[] = [];
    const addBox = (title: string, paths: string[], column: number, y: number) => {
      const x = 22 + column * COLUMN_STEP;
      const height = paths.length * ROW_HEIGHT + 34;
      folders.push({ title, x: x - 10, y, height });
      for (const [row, path] of paths.entries()) {
        const label = title === folderOf(path) ? path.slice(path.lastIndexOf("/") + 1) : path;
        files.set(path, { x, y: y + 27 + row * ROW_HEIGHT, label });
      }
      return y + height + 16;
    };

    const bottoms = COLUMNS.map(() => 16);
    const byFolder = Map.groupBy(
      data.files.filter((path) => !isTest(path)),
      folderOf,
    );
    // In the order of COLUMNS, and a folder that is not listed before them
    const rank = (folder: string) => COLUMNS[columnOf(folder)]!.indexOf(folder);
    for (const folder of [...byFolder.keys()].toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b))) {
      const column = columnOf(folder);
      bottoms[column] = addBox(folder === "." ? "Top folder" : folder, byFolder.get(folder)!, column, bottoms[column]!);
    }
    let height = Math.max(...bottoms);

    if (testsBox.checked) {
      const rows = Math.ceil(data.tests.length / COLUMNS.length);
      const top = height + 14;
      for (let column = 0; column * rows < data.tests.length; column++) {
        const part = data.tests.slice(column * rows, (column + 1) * rows);
        height = Math.max(height, addBox(column === 0 ? "Tests" : "", part, column, top));
      }
    }
    return { files, folders, height };
  }

  type Point = { x: number; y: number };
  function curve(from: Point, to: Point) {
    const y1 = from.y + 11;
    const y2 = to.y + 11;
    if (from.x === to.x) {
      const x = from.x + FILE_WIDTH;
      const bend = x + 18 + Math.min(34, Math.abs(y1 - y2) * 0.12);
      return `M${x} ${y1}C${bend} ${y1} ${bend} ${y2} ${x + 5} ${y2}`;
    }
    const toRight = to.x > from.x;
    const x1 = toRight ? from.x + FILE_WIDTH : from.x;
    const x2 = toRight ? to.x - 5 : to.x + FILE_WIDTH + 5;
    const bend = (toRight ? 1 : -1) * Math.max(34, Math.abs(x2 - x1) * 0.45);
    return `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
  }

  const arrow = (id: string, color: string) =>
    `<marker id="${id}" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" fill="${color}"/></marker>`;

  function drawGraph() {
    const { files, folders, height } = layOut();
    const links = data.links
      .filter((link) => element(show[styleOf(link)]).checked && files.has(link.from) && files.has(link.to))
      .toSorted((a, b) => Number(isImport(b)) - Number(isImport(a))); // pink lines on top
    const isOn = ({ from, to }: Link) => from === picked || to === picked;
    const near = new Set(links.filter(isOn).flatMap(({ from, to }) => [from, to]));
    if (picked) near.add(picked);

    graph.setAttribute("viewBox", `0 0 ${COLUMNS.length * COLUMN_STEP + 20} ${height}`);
    graph.classList.toggle("picked", picked !== undefined);
    graph.innerHTML = [
      `<defs>${arrow("import-arrow", "#8fd3ff")}${arrow("run-arrow", "#ff5c8a")}</defs>`,
      ...folders.map(
        ({ title, x, y, height }) =>
          `<g class="folder"><rect x="${x}" y="${y}" width="${FILE_WIDTH + 20}" height="${height}" rx="5"/><text x="${x + 10}" y="${y + 18}">${escape(title)}</text></g>`,
      ),
      ...links.map(
        (link) =>
          `<path class="link ${styleOf(link)} ${isOn(link) ? "on" : ""}" d="${curve(files.get(link.from)!, files.get(link.to)!)}" marker-end="url(#${isImport(link) ? "import" : "run"}-arrow)"/>`,
      ),
      ...[...files].map(([path, { x, y, label }]) => {
        const text = label.length > MAX_LABEL ? `…${label.slice(1 - MAX_LABEL)}` : label;
        return `<g class="file ${near.has(path) ? "on" : ""}" data-file="${escape(path)}" tabindex="0" role="button" aria-pressed="${path === picked}" aria-label="${escape(path)}"><title>${escape(path)}</title><rect x="${x}" y="${y}" width="${FILE_WIDTH}" height="23" rx="3"/><text x="${x + 7}" y="${y + 16}">${escape(text)}</text></g>`;
      }),
    ].join("");
  }

  /** Finds all files that import this one, directly or through other files. */
  function findImporters(path: string) {
    const found = new Set([path]);
    // A Set also goes over what is added during the loop
    for (const file of found)
      for (const link of data.links) if (isImport(link) && link.to === file) found.add(link.from);
    found.delete(path);
    return [...found];
  }

  const item = (path: string, note = "") =>
    `<li><button type="button" data-file="${escape(path)}">${escape(path)}</button>${note && `<small>${escape(note)}</small>`}</li>`;
  const list = (title: string, items: string[]) =>
    `<div><h3>${title}</h3>${items.length > 0 ? `<ul>${items.join("")}</ul>` : "<p>None</p>"}</div>`;

  function drawDetails() {
    const imports = data.links.filter(isImport);
    if (!picked) {
      const importers = Map.groupBy(
        imports.filter(({ from }) => !isTest(from)),
        ({ to }) => to,
      );
      const top = [...importers].toSorted(([, a], [, b]) => b.length - a.length).slice(0, 6);
      const items = top.map(([path, links]) => item(path, `Imported by ${count(links.length, "file")}`));
      details.innerHTML = `<h2>Most imported files</h2><p>A change to these can affect the most code. Tests are not counted.</p><ul class="columns">${items.join("")}</ul>`;
      return;
    }

    const note = ({ kind }: Link) => (kind === "type import" ? "Types only" : "");
    const importers = findImporters(picked);
    const testCount = importers.filter(isTest).length;
    const direct = imports.filter(({ to }) => to === picked);
    const run = data.links.filter((link) => !isImport(link) && (link.from === picked || link.to === picked));
    details.innerHTML = [
      `<h2>${escape(picked)}</h2>`,
      importers.length > 0
        ? `<p>Imported by ${count(importers.length - testCount, "file")} and ${count(testCount, "test file")}, directly or through other files.</p>`
        : "<p>No file imports it.</p>",
      '<div class="columns">',
      list(
        "Imports",
        imports.filter(({ from }) => from === picked).map((link) => item(link.to, note(link))),
      ),
      list(
        "Imported directly by",
        direct.filter(({ from }) => !isTest(from)).map((link) => item(link.from, note(link))),
      ),
      list(
        "Imported directly by tests",
        direct.filter(({ from }) => isTest(from)).map((link) => item(link.from, note(link))),
      ),
      list(
        "Links at run time",
        run.map(({ from, to, kind, names }) => {
          const isSender = from === picked;
          return item(
            isSender ? to : from,
            `${isSender ? "Sent" : "Received"} by this file, ${kind}: ${names.join(", ")}`,
          );
        }),
      ),
      "</div>",
    ].join("");
  }

  function draw() {
    if (picked && isTest(picked) && !testsBox.checked) picked = undefined;
    drawGraph();
    drawDetails();
  }

  function pick(path: string | undefined) {
    picked = path;
    if (path && isTest(path)) testsBox.checked = true;
    draw();
  }

  const fileAt = (event: Event) =>
    (event.target as Element).closest<HTMLElement | SVGElement>("[data-file]")?.dataset.file;
  const toggle = (path: string) => pick(path === picked ? undefined : path);
  graph.addEventListener("click", (event) => {
    const path = fileAt(event);
    if (path) toggle(path);
  });
  graph.addEventListener("keydown", (event) => {
    const path = fileAt(event);
    if (!path || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    toggle(path);
    graph.querySelector<SVGElement>(`[data-file="${CSS.escape(path)}"]`)?.focus({ preventScroll: true });
  });
  details.addEventListener("click", (event) => {
    const path = fileAt(event);
    if (path) pick(path);
  });
  for (const id of [...Object.values(show), "show-tests"]) element(id).addEventListener("change", draw);
  element("show-all").addEventListener("click", () => {
    find.value = "";
    pick(undefined);
  });

  find.addEventListener("input", () => {
    if (data.files.includes(find.value)) pick(find.value); // picked from the suggestions
  });
  find.addEventListener("keydown", (event) => {
    const text = find.value.trim().toLowerCase();
    if (event.key !== "Enter" || !text) return;
    const matches = data.files.filter((path) => path.toLowerCase().includes(text));
    const match = matches.find((path) => !isTest(path)) ?? matches[0];
    if (match) pick(match);
  });
  element("files").innerHTML = data.files.map((path) => `<option value="${escape(path)}">`).join("");

  const serviceOf = (path: string) => /^services\/([^/]+)\//.exec(path)?.[1];
  // Its index.ts is the one file of a service that others may import
  const crossing = data.links.filter((link) => {
    const [from, to] = [serviceOf(link.from), serviceOf(link.to)];
    return (
      isImport(link) && !isTest(link.from) && from && to && from !== to && !/^services\/[^/]+\/index\.ts$/.test(link.to)
    );
  });
  element("finding").textContent =
    crossing.length === 0
      ? "No service imports private files of another"
      : `${count(crossing.length, "import")} of private files of another service`;
  element("run-links").innerHTML = data.links
    .filter((link) => !isImport(link))
    .map(
      ({ from, to, kind, names }) =>
        `<li><b>${escape(names.join(", "))}</b><small>${kind}</small><small>${escape(from)} → ${escape(to)}</small></li>`,
    )
    .join("");
  element("problems").innerHTML = data.problems.map((problem) => `<li>${escape(problem)}</li>`).join("");
  element("created").textContent =
    `Created ${data.createdAt} from commit ${data.commit}${data.changed ? ", with changes that are not committed" : ""}. Run "mise run dependency-graph" to update it.`;
  draw();
}
