/**
 * Module 7.3 — Personal Causal World Graph.
 *
 * Lightweight JSON graph: source facts update nodes, then dependency edges
 * propagate versioned "needs_check" events. It does not autonomously send,
 * schedule, pay, submit, or install anything; existing approved handlers
 * consume the resulting pending effects.
 */
export const CAUSAL_GRAPH_KEY = 'amitai:causal-graph:v1';
export const CAUSAL_GRAPH_MAX_NODES = 240;
export const CAUSAL_GRAPH_MAX_EDGES = 480;

export type CausalNodeStatus = 'known' | 'pending' | 'needs_check' | 'completed' | 'stale';
export interface CausalNode {
  id: string;
  type: string;
  value: any;
  status: CausalNodeStatus;
  version: number;
  updatedAt: number;
  source?: string;
}
export interface CausalEdge { from: string; to: string; effect: string; enabled: boolean }
export interface CausalGraph { version: 1; nodes: CausalNode[]; edges: CausalEdge[]; updatedAt: number }
export interface CausalStore { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }

const DEFAULT_EDGES: CausalEdge[] = [
  { from: 'exam_form', to: 'deadline', effect: 'deadline_changed', enabled: true },
  { from: 'deadline', to: 'required_pdf', effect: 'check_required_document', enabled: true },
  { from: 'required_pdf', to: 'calendar_event', effect: 'refresh_calendar_reminder', enabled: true },
  { from: 'calendar_event', to: 'telegram_alert', effect: 'queue_alert_if_enabled', enabled: true },
];

const safeId = (v: string) => String(v || '').trim().toLowerCase().replace(/[^a-z0-9:_-]+/g, '_').slice(0, 100);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function emptyCausalGraph(now = Date.now()): CausalGraph {
  return { version: 1, nodes: [], edges: clone(DEFAULT_EDGES), updatedAt: now };
}

export function validateCausalGraph(raw: any, now = Date.now()): CausalGraph {
  const base = emptyCausalGraph(now);
  if (!raw || typeof raw !== 'object') return base;
  const nodes: CausalNode[] = Array.isArray(raw.nodes) ? raw.nodes.slice(-CAUSAL_GRAPH_MAX_NODES).filter((n: any) =>
    n && typeof n.id === 'string' && safeId(n.id) === n.id && typeof n.type === 'string' &&
    ['known', 'pending', 'needs_check', 'completed', 'stale'].includes(n.status) &&
    Number.isFinite(n.version) && Number.isFinite(n.updatedAt),
  ).map((n: any) => ({ id: n.id, type: String(n.type).slice(0, 60), value: n.value, status: n.status, version: Math.max(1, n.version), updatedAt: n.updatedAt, source: typeof n.source === 'string' ? n.source.slice(0, 120) : undefined })) : [];
  const ids = new Set(nodes.map(n => n.id));
  const edges: CausalEdge[] = Array.isArray(raw.edges) ? raw.edges.slice(0, CAUSAL_GRAPH_MAX_EDGES).filter((e: any) =>
    e && safeId(e.from) === e.from && safeId(e.to) === e.to && e.from !== e.to &&
    typeof e.effect === 'string' && e.effect.length <= 100 && typeof e.enabled === 'boolean',
  ).map((e: any) => ({ from: e.from, to: e.to, effect: e.effect, enabled: e.enabled })) : [];
  // Keep defaults even when a persisted graph was created by an older build.
  for (const e of DEFAULT_EDGES) if (!edges.some(x => x.from === e.from && x.to === e.to)) edges.push({ ...e });
  return { version: 1, nodes, edges, updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : now };
}

export async function loadCausalGraph(store: CausalStore, now = Date.now()): Promise<CausalGraph> {
  try { return validateCausalGraph(JSON.parse((await store.get(CAUSAL_GRAPH_KEY)) || 'null'), now); }
  catch { return emptyCausalGraph(now); }
}

export async function saveCausalGraph(store: CausalStore, graph: CausalGraph): Promise<void> {
  const clean = validateCausalGraph(graph);
  clean.updatedAt = Date.now();
  clean.nodes = clean.nodes.slice(-CAUSAL_GRAPH_MAX_NODES);
  clean.edges = clean.edges.slice(0, CAUSAL_GRAPH_MAX_EDGES);
  await store.set(CAUSAL_GRAPH_KEY, JSON.stringify(clean));
}

export interface CausalUpdate { id: string; type: string; value: any; source?: string; status?: CausalNodeStatus }
export interface CausalPropagation { graph: CausalGraph; changed: string[]; effects: Array<{ nodeId: string; effect: string; sourceId: string; sourceVersion: number }> }

/** Upsert facts and propagate changed versions through enabled edges, bounded against cycles. */
export function propagateCausalUpdate(input: CausalGraph, update: CausalUpdate, now = Date.now()): CausalPropagation {
  const graph = validateCausalGraph(input, now);
  const id = safeId(update.id);
  if (!id || !safeId(update.type)) return { graph, changed: [], effects: [] };
  const changed: string[] = [];
  const effects: CausalPropagation['effects'] = [];
  const upsert = (node: CausalNode) => {
    const i = graph.nodes.findIndex(n => n.id === node.id);
    if (i >= 0) graph.nodes[i] = node; else graph.nodes.push(node);
  };
  const old = graph.nodes.find(n => n.id === id);
  const same = !!old && JSON.stringify(old.value) === JSON.stringify(update.value) && old.status === (update.status || 'known');
  if (same) return { graph, changed, effects };
  const root: CausalNode = {
    id, type: update.type.slice(0, 60), value: update.value, status: update.status || 'known',
    version: (old?.version || 0) + 1, updatedAt: now, source: update.source,
  };
  upsert(root); changed.push(id);
  const queue = [root];
  const visited = new Set<string>([id]);
  while (queue.length && visited.size < 64) {
    const source = queue.shift()!;
    for (const edge of graph.edges.filter(e => e.enabled && e.from === source.id)) {
      if (visited.has(edge.to)) continue;
      visited.add(edge.to);
      const previous = graph.nodes.find(n => n.id === edge.to);
      const target: CausalNode = {
        id: edge.to,
        type: previous?.type || edge.to,
        value: { trigger: edge.effect, causedBy: source.id, sourceValue: source.value, sourceVersion: source.version },
        status: 'needs_check',
        version: (previous?.version || 0) + 1,
        updatedAt: now,
        source: `causal:${source.id}`,
      };
      upsert(target); changed.push(target.id);
      effects.push({ nodeId: target.id, effect: edge.effect, sourceId: source.id, sourceVersion: source.version });
      queue.push(target);
    }
  }
  graph.nodes = graph.nodes.slice(-CAUSAL_GRAPH_MAX_NODES);
  graph.updatedAt = now;
  return { graph, changed, effects };
}

export async function updateCausalGraph(store: CausalStore, update: CausalUpdate, now = Date.now()): Promise<CausalPropagation> {
  const result = propagateCausalUpdate(await loadCausalGraph(store, now), update, now);
  if (result.changed.length) {
    await saveCausalGraph(store, result.graph);
    try { console.log(`[JarvisSovereign] CausalGraph | source=${safeId(update.id)} propagated=${result.effects.map(e => e.nodeId).join(',') || 'none'}`); } catch {}
  }
  return result;
}

/** A downstream consumer can claim a pending effect once, without replaying completed work. */
export async function completeCausalNode(store: CausalStore, id: string, now = Date.now()): Promise<boolean> {
  const graph = await loadCausalGraph(store, now);
  const node = graph.nodes.find(n => n.id === safeId(id));
  if (!node || node.status === 'completed') return false;
  node.status = 'completed'; node.updatedAt = now;
  await saveCausalGraph(store, graph);
  return true;
}
