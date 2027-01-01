/**
 * 霊園の地図: 地図の枠と台帳の物理区画を、区名と番号で結びつける決まり
 *
 * 違うお墓に印を付けないことを一番に考え、一つに決まらない時は結ばない。
 */

export interface MapSection {
  key: string;
  /** この区にあたる台帳の区名 */
  areas: string[];
  /** 同じ区名をいくつかの区で使う時の、番号の頭（例 "3.0-"） */
  prefix?: string | undefined;
}

export interface MatchFrame {
  id: string;
  kind: 'grave' | 'facility';
  sectionKey: string;
  label: string | null;
  staffLinked: boolean;
}

export interface MatchPlot {
  id: string;
  areaName: string;
  displayNumber: string | null;
  plotNumber: string;
  staffLinked: boolean;
}

export interface FramePlotLink {
  frameId: string;
  plotId: string;
}

/** 移行したデータに付いている内部用の番号の頭。お墓の番号ではない */
const LEGACY_PREFIX = 'legacy-';

const normalize = (text: string): string =>
  text
    .normalize('NFKC')
    .toUpperCase()
    .replace(/(?<=[A-Z0-9])[‐‑–—−ー](?=\d)/g, '-')
    .trim();

const normalizeArea = (area: string): string =>
  normalize(area).replace(/\s+/g, '').replace(/区$/, '');

/** 「25/2」を「25-1/2」に揃える。「12-1/2」「10 3/4」はそのまま分数として読む */
function normalizePart(text: string): string {
  const part = text.trim().replace(/\s+/g, '-');
  const fraction = part.match(/^(.*\d)\/(\d+)$/);
  if (!fraction) return part;
  const [, whole = '', denominator = ''] = fraction;
  return /^\d.*-\d+$/.test(whole) ? part : `${whole}-1/${denominator}`;
}

/** 番号を一つずつに分け、書き方を揃えて並べる */
export function labelParts(label: string): string[] {
  let zone = '';
  return normalize(label)
    .split(/[、,・.]/)
    .map(normalizePart)
    .filter(Boolean)
    .map((part) => {
      const own = part.match(/^[A-Z]-/);
      if (own) zone = own[0];
      // 「A-6・7」の7のように、2つ目から区の文字が省かれている時は前の文字を引き継ぐ
      return !own && /^\d+$/.test(part) ? zone + part : part;
    })
    .sort();
}

const keyOf = (parts: string[]): string => parts.join('+');

interface Entry {
  id: string;
  parts: string[];
  /** 自動で結んでよいか（職員が結んだものは数えるだけで、結ばない） */
  free: boolean;
}

function groupByKey(entries: Entry[]): Map<string, Entry[]> {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = keyOf(entry.parts);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return groups;
}

/** 番号が並ぶ側（wholes）の番号が、相手側（singles）に全部一つずつある時の組み合わせ */
function matchSplit(wholes: Entry[], singles: Map<string, Entry[]>, used: Set<string>) {
  const candidates = wholes
    .filter((whole) => whole.parts.length > 1 && new Set(whole.parts).size === whole.parts.length)
    .map((whole) => ({
      whole,
      targets: whole.parts.map((part) => {
        const found = singles.get(part) ?? [];
        const only = found.length === 1 ? found[0] : undefined;
        return only?.free && !used.has(only.id) ? only : undefined;
      }),
    }))
    .filter((row): row is { whole: Entry; targets: Entry[] } => row.targets.every(Boolean));

  const claims = new Map<string, number>();
  for (const { targets } of candidates) {
    for (const target of targets) claims.set(target.id, (claims.get(target.id) ?? 0) + 1);
  }
  return candidates.filter(({ targets }) => targets.every((target) => claims.get(target.id) === 1));
}

function matchSection(frames: Entry[], plots: Entry[]): FramePlotLink[] {
  const links: FramePlotLink[] = [];
  const usedFrames = new Set<string>();
  const usedPlots = new Set<string>();
  const add = (frame: Entry, plot: Entry) => {
    links.push({ frameId: frame.id, plotId: plot.id });
    usedFrames.add(frame.id);
    usedPlots.add(plot.id);
  };

  const framesByKey = groupByKey(frames);
  const plotsByKey = groupByKey(plots);
  const isOnly = (groups: Map<string, Entry[]>, entry: Entry) =>
    groups.get(keyOf(entry.parts))?.length === 1;

  for (const [key, sameFrames] of framesByKey) {
    const samePlots = plotsByKey.get(key) ?? [];
    const [frame] = sameFrames;
    const [plot] = samePlots;
    if (sameFrames.length !== 1 || samePlots.length !== 1 || !frame || !plot) continue;
    if (frame.free && plot.free) add(frame, plot);
  }

  const restPlots = plots.filter(
    (plot) => plot.free && !usedPlots.has(plot.id) && isOnly(plotsByKey, plot)
  );
  for (const { whole, targets } of matchSplit(restPlots, framesByKey, usedFrames)) {
    for (const target of targets) add(target, whole);
  }

  const restFrames = frames.filter(
    (frame) => frame.free && !usedFrames.has(frame.id) && isOnly(framesByKey, frame)
  );
  for (const { whole, targets } of matchSplit(restFrames, plotsByKey, usedPlots)) {
    for (const target of targets) add(whole, target);
  }
  return links;
}

function plotLabel(plot: MatchPlot): string | null {
  const display = plot.displayNumber?.trim();
  if (display) return display;
  return plot.plotNumber.startsWith(LEGACY_PREFIX) ? null : plot.plotNumber;
}

/** 区画がどの区のものかと、区の中での番号 */
function locateSection(
  sectionsByArea: Map<string, MapSection[]>,
  plot: MatchPlot
): { section: MapSection; label: string | null } | null {
  const candidates = sectionsByArea.get(normalizeArea(plot.areaName)) ?? [];
  const label = plotLabel(plot);
  if (label !== null) {
    const text = normalize(label);
    const byPrefix = candidates.find(
      (section) => section.prefix && text.startsWith(normalize(section.prefix))
    );
    if (byPrefix?.prefix) {
      return { section: byPrefix, label: text.slice(normalize(byPrefix.prefix).length) };
    }
  }
  const plain = candidates.filter((section) => !section.prefix);
  const [only] = plain;
  return plain.length === 1 && only ? { section: only, label } : null;
}

/** 「A-80」のように番号の頭に区の名前が付いている時の、区の中での番号 */
function innerParts(areaName: string, label: string): string[] {
  const head = `${normalizeArea(areaName)}-`;
  const text = normalize(label);
  return text.startsWith(head) ? labelParts(text.slice(head.length)) : [];
}

/** 台帳の区名が、地図のこの区にあたるか */
export const isAreaOf = (section: MapSection, areaName: string): boolean =>
  section.areas.some((area) => normalizeArea(area) === normalizeArea(areaName));

function groupSectionsByArea(sections: MapSection[]): Map<string, MapSection[]> {
  const groups = new Map<string, MapSection[]>();
  for (const section of sections) {
    for (const area of section.areas) {
      const key = normalizeArea(area);
      groups.set(key, [...(groups.get(key) ?? []), section]);
    }
  }
  return groups;
}

function groupFramesBySection(frames: MatchFrame[]): Map<string, MatchFrame[]> {
  const groups = new Map<string, MatchFrame[]>();
  for (const frame of frames) {
    const group = groups.get(frame.sectionKey);
    if (group) group.push(frame);
    else groups.set(frame.sectionKey, [frame]);
  }
  return groups;
}

export function matchPlotsToFrames(
  sections: MapSection[],
  frames: MatchFrame[],
  plots: MatchPlot[]
): { links: FramePlotLink[]; unplacedPlotIds: string[] } {
  const sectionsByArea = groupSectionsByArea(sections);
  const framesBySection = groupFramesBySection(frames);
  const plotsBySection = new Map<string, Array<{ plot: MatchPlot; label: string | null }>>();
  for (const plot of plots) {
    const located = locateSection(sectionsByArea, plot);
    if (!located) continue;
    const key = located.section.key;
    plotsBySection.set(key, [...(plotsBySection.get(key) ?? []), { plot, label: located.label }]);
  }

  const links: FramePlotLink[] = [];
  for (const [sectionKey, sectionPlots] of plotsBySection) {
    const sectionFrames = framesBySection.get(sectionKey) ?? [];

    const facilities = sectionFrames.filter((frame) => frame.kind === 'facility');
    const [facility] = facilities;
    if (facility) {
      // 施設の中の並びは地図にないので、施設の枠一つに区画をまとめてつなぐ
      if (facilities.length > 1) continue;
      for (const { plot } of sectionPlots) {
        if (!plot.staffLinked) links.push({ frameId: facility.id, plotId: plot.id });
      }
      continue;
    }

    const frameEntries = sectionFrames.flatMap((frame): Entry[] => {
      const parts = frame.label ? labelParts(frame.label) : [];
      return parts.length > 0 ? [{ id: frame.id, parts, free: !frame.staffLinked }] : [];
    });
    const known = new Set(frameEntries.flatMap((entry) => [keyOf(entry.parts), ...entry.parts]));
    const isKnown = (parts: string[]) =>
      parts.length > 0 && (known.has(keyOf(parts)) || parts.every((part) => known.has(part)));

    const plotEntries = sectionPlots.flatMap(({ plot, label }): Entry[] => {
      if (label === null) return [];
      const free = !plot.staffLinked;
      const parts = labelParts(label);
      if (!isKnown(parts)) {
        const inner = innerParts(plot.areaName, label);
        if (isKnown(inner)) return [{ id: plot.id, parts: inner, free }];
      }
      return parts.length > 0 ? [{ id: plot.id, parts, free }] : [];
    });
    links.push(...matchSection(frameEntries, plotEntries));
  }

  const placed = new Set(links.map((link) => link.plotId));
  return {
    links,
    unplacedPlotIds: plots
      .filter((plot) => !plot.staffLinked && !placed.has(plot.id))
      .map((plot) => plot.id),
  };
}

const MAX_CANDIDATES = 6;
/** 「25-1/2」のように分けた番号の、分ける前の番号 */
const wholeOf = (part: string): string => part.replace(/-\d+\/\d+$/, '');

/** 番号の近さ。0 同じ / 1 一部が同じ / 2 分ける前の番号が同じ / null 近くない */
function closeness(frameParts: string[], plotParts: string[]): number | null {
  if (frameParts.length === 0 || plotParts.length === 0) return null;
  if (keyOf(frameParts) === keyOf(plotParts)) return 0;
  if (plotParts.some((part) => frameParts.includes(part))) return 1;
  const wholes = new Set(frameParts.map(wholeOf));
  return plotParts.some((part) => wholes.has(wholeOf(part))) ? 2 : null;
}

export interface PlotCandidates {
  /** 地図の区。一つに決まらない時は null */
  sectionKey: string | null;
  frameIds: string[];
}

/** 自動では結べない区画について、職員に見せる候補の枠を近い順に選ぶ */
export function findCandidates(
  sections: MapSection[],
  frames: MatchFrame[],
  plots: MatchPlot[]
): Map<string, PlotCandidates> {
  const sectionsByArea = groupSectionsByArea(sections);
  const framesBySection = new Map(
    [...groupFramesBySection(frames)].map(([key, group]) => [
      key,
      group.map((frame) => ({ id: frame.id, parts: frame.label ? labelParts(frame.label) : [] })),
    ])
  );

  return new Map(
    plots.map((plot): [string, PlotCandidates] => {
      const located = locateSection(sectionsByArea, plot);
      if (!located) return [plot.id, { sectionKey: null, frameIds: [] }];
      const { section, label } = located;
      if (label === null) return [plot.id, { sectionKey: section.key, frameIds: [] }];
      const readings = [labelParts(label), innerParts(plot.areaName, label)];
      const frameIds = (framesBySection.get(section.key) ?? [])
        .flatMap(({ id, parts }) => {
          const found = readings
            .map((reading) => closeness(parts, reading))
            .filter((value) => value !== null);
          return found.length > 0 ? [{ id, rank: Math.min(...found) }] : [];
        })
        .sort((a, b) => a.rank - b.rank)
        .slice(0, MAX_CANDIDATES)
        .map(({ id }) => id);
      return [plot.id, { sectionKey: section.key, frameIds }];
    })
  );
}
