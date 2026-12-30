import { shelfItems, type RoomView } from "./crdt";
import { BUCKET_CAT_LABEL, CAT_LABEL, SHELVES, STATUSES, SHELF_LABEL, SHELF_STATUS_INFO, catOf, fmtEpKey, fmtRating, ratingLabel, sortEpKeys, type Shelf } from "./model";

export function exportRoomMarkdown(view: RoomView): string {
  const title = [view.meta?.icon, view.meta?.name || "Watchlist"].filter(Boolean).join(" ");
  const activeMembers = view.members.filter((m) => !m.left);
  const lines: string[] = [
    `# ${title}`,
    "",
    `${view.items.length} ${view.items.length === 1 ? "title" : "titles"} · ${activeMembers.length} ${activeMembers.length === 1 ? "member" : "members"}`,
  ];

  if (view.items.length === 0) {
    lines.push("", "_No titles yet._");
    return lines.join("\n") + "\n";
  }

  for (const shelf of SHELVES) {
    const groups = shelfItems(view, shelf);
    if (!STATUSES.some((st) => groups[st].length)) continue;
    lines.push("", `## ${SHELF_LABEL[shelf]}`);
    appendStatuses(lines, view, groups, SHELF_STATUS_INFO[shelf], shelf);
  }
  return lines.join("\n") + "\n";
}

function appendStatuses(lines: string[], view: RoomView, groups: RoomView["byStatus"], info: typeof SHELF_STATUS_INFO.watch, shelf: Shelf) {
  for (const st of STATUSES) {
    const list = groups[st];
    if (!list.length) continue;
    lines.push("", `### ${info[st].label} (${list.length})`, "");
    for (const item of list) {
      const cat = item.bucket ? (item.bcat ? BUCKET_CAT_LABEL[item.bcat] : "Goal") : CAT_LABEL[catOf(item)];
      const meta = item.bucket ? [cat, item.sub].filter(Boolean).join(" · ") : [cat, item.year].filter(Boolean).join(" · ");
      const head = item.url ? `[**${item.title}**](${item.url})` : `**${item.title}**`;
      const avg = item.avg !== null ? ` — ${fmtRating(Math.round(item.avg * 10) / 10)}/10 (${ratingLabel(Math.round(item.avg))})` : "";
      const prefix = shelf === "bucket" ? (st === "done" ? "- [x] " : "- [ ] ") : "- ";
      lines.push(`${prefix}${head}${meta ? ` (${meta})` : ""}${avg}`);
      if (item.tags.length) lines.push(`  - Tags: ${item.tags.join(", ")}`);
      if (item.progress) lines.push(`  - Progress: ${[item.progress.at, item.progress.note].filter(Boolean).join(" — ")}`);

      const whoPubs = [...new Set([...Object.keys(item.ratings), ...Object.keys(item.takes)])].sort((a, b) =>
        (view.memberMap.get(a)?.name ?? a).localeCompare(view.memberMap.get(b)?.name ?? b),
      );
      for (const pub of whoPubs) {
        const who = view.memberMap.get(pub)?.name ?? "Someone";
        const r = item.ratings[pub];
        const take = item.takes[pub]?.text;
        const parts: string[] = [];
        if (r !== undefined) parts.push(`${fmtRating(Math.round(r * 10) / 10)}/10 (${ratingLabel(r)})`);
        if (take) parts.push(`"${take}"`);
        if (parts.length) lines.push(`  - ${who}: ${parts.join(" — ")}`);
      }
      if (item.epRatings) {
        const epKeys = Object.keys(item.epRatings).sort(sortEpKeys);
        for (const ep of epKeys) {
          const epVals = Object.entries(item.epRatings[ep]).map(([pub, val]) => {
            const who = view.memberMap.get(pub)?.name ?? "Someone";
            const tk = item.epTakes?.[ep]?.[pub]?.text;
            return `${who} ${fmtRating(val)}/10${tk ? ` ("${tk}")` : ""}`;
          });
          if (epVals.length) lines.push(`  - ${fmtEpKey(ep)}: ${epVals.join(", ")}`);
        }
      }
    }
  }
}

export function exportRoomJson(view: RoomView): string {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    meta: view.meta,
    members: view.members.map((m) => ({
      pub: m.pub,
      name: m.name,
      color: m.color,
      ...(m.since !== undefined ? { since: m.since } : {}),
      ...(m.left ? { left: true } : {}),
    })),
    sites: view.sites.map((s) => ({
      id: s.id,
      name: s.name,
      url: s.url,
    })),
    items: STATUSES.flatMap((st) =>
      view.byStatus[st].map((it) => ({
        id: it.id,
        title: it.title,
        kind: it.kind,
        ...(it.fmt ? { fmt: it.fmt } : {}),
        ...(it.bucket ? { bucket: true } : {}),
        ...(it.bucket && it.bcat ? { bcat: it.bcat } : {}),
        ...(it.year !== undefined ? { year: it.year } : {}),
        ...(it.mins !== undefined ? { mins: it.mins } : {}),
        ...(it.url ? { url: it.url } : {}),
        ...(it.poster ? { poster: it.poster } : {}),
        ...(it.sub ? { sub: it.sub } : {}),
        status: it.status.st,
        ...(it.tags.length ? { tags: it.tags } : {}),
        ...(it.progress ? { progress: it.progress } : {}),
        queueOrder: it.status.q,
        addedAt: it.at,
        addedBy: view.memberMap.get(it.by)?.name ?? it.by,
        avgRating: it.avg !== null ? Math.round(it.avg * 10) / 10 : null,
        ratings: Object.fromEntries(
          Object.entries(it.directRatings ?? (it.epRatings ? {} : it.ratings)).map(([pub, value]) => [
            pub,
            { name: view.memberMap.get(pub)?.name ?? "Someone", value },
          ]),
        ),
        takes: Object.fromEntries(
          Object.entries(it.takes).map(([pub, tk]) => [
            pub,
            { name: view.memberMap.get(pub)?.name ?? "Someone", text: tk.text, at: tk.t },
          ]),
        ),
        ...(it.epRatings
          ? {
              episodes: Object.fromEntries(
                Object.keys(it.epRatings)
                  .sort(sortEpKeys)
                  .map((ep) => [
                    ep,
                    {
                      ratings: Object.fromEntries(
                        Object.entries(it.epRatings![ep]).map(([pub, value]) => [
                          pub,
                          { name: view.memberMap.get(pub)?.name ?? "Someone", value },
                        ]),
                      ),
                      ...(it.epTakes?.[ep]
                        ? {
                            takes: Object.fromEntries(
                              Object.entries(it.epTakes[ep]).map(([pub, tk]) => [
                                pub,
                                { name: view.memberMap.get(pub)?.name ?? "Someone", text: tk.text, at: tk.t },
                              ]),
                            ),
                          }
                        : {}),
                    },
                  ]),
              ),
            }
          : {}),
      })),
    ),
  };
  return JSON.stringify(payload, null, 2);
}

/** One JSON bundle containing every list on this device. Individual lists follow the same v1 schema. */
export function exportAllRoomsJson(rooms: { tag: string; view: RoomView }[]): string {
  return JSON.stringify(
    {
      version: 1,
      bundle: "all-lists",
      exportedAt: new Date().toISOString(),
      lists: rooms.map(({ tag, view }) => ({
        tag,
        ...JSON.parse(exportRoomJson(view)),
      })),
    },
    null,
    2,
  );
}
