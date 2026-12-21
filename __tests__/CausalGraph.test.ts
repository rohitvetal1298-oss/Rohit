import {
  completeCausalNode, emptyCausalGraph, loadCausalGraph, propagateCausalUpdate,
  saveCausalGraph, updateCausalGraph, validateCausalGraph, CAUSAL_GRAPH_KEY,
} from '../src/lib/causalGraph';

const store = () => {
  const data: Record<string, string> = {};
  return { get: async (k: string) => data[k] ?? null, set: async (k: string, v: string) => { data[k] = v; }, data };
};

describe('Module 7.3 personal causal world graph', () => {
  it('propagates exam form -> deadline -> required PDF -> calendar -> Telegram alert', () => {
    const out = propagateCausalUpdate(emptyCausalGraph(100), {
      id: 'exam_form', type: 'exam_form', value: { name: 'UPSC form', id: 'F-1' }, source: 'notice',
    }, 200);
    expect(out.changed).toEqual(['exam_form', 'deadline', 'required_pdf', 'calendar_event', 'telegram_alert']);
    expect(out.effects.map(x => x.effect)).toEqual([
      'deadline_changed', 'check_required_document', 'refresh_calendar_reminder', 'queue_alert_if_enabled',
    ]);
    expect(out.graph.nodes.find(n => n.id === 'telegram_alert')?.status).toBe('needs_check');
  });

  it('is idempotent for an unchanged source fact', () => {
    const first = propagateCausalUpdate(emptyCausalGraph(), { id: 'deadline', type: 'deadline', value: '2027-01-10' }, 10);
    const second = propagateCausalUpdate(first.graph, { id: 'deadline', type: 'deadline', value: '2027-01-10' }, 20);
    expect(second.changed).toEqual([]);
    expect(second.effects).toEqual([]);
  });

  it('increments versions and re-propagates when a source fact changes', () => {
    const a = propagateCausalUpdate(emptyCausalGraph(), { id: 'deadline', type: 'deadline', value: '2027-01-10' }, 10);
    const b = propagateCausalUpdate(a.graph, { id: 'deadline', type: 'deadline', value: '2027-01-11' }, 20);
    expect(b.graph.nodes.find(n => n.id === 'deadline')?.version).toBe(2);
    expect(b.effects[0]).toMatchObject({ nodeId: 'required_pdf', sourceId: 'deadline', sourceVersion: 2 });
  });

  it('bounds cycles and does not revisit a node', () => {
    const graph = emptyCausalGraph();
    graph.edges.push({ from: 'telegram_alert', to: 'exam_form', effect: 'cycle', enabled: true });
    const out = propagateCausalUpdate(graph, { id: 'exam_form', type: 'exam_form', value: 1 });
    expect(out.changed.filter(x => x === 'exam_form')).toHaveLength(1);
    expect(out.changed.length).toBeLessThanOrEqual(5);
  });

  it('persists and reloads the graph in JSON storage', async () => {
    const s = store();
    const out = propagateCausalUpdate(emptyCausalGraph(), { id: 'deadline', type: 'deadline', value: '2027-02-01' });
    await saveCausalGraph(s, out.graph);
    expect(s.data[CAUSAL_GRAPH_KEY]).toBeTruthy();
    expect((await loadCausalGraph(s)).nodes.some(n => n.id === 'required_pdf')).toBe(true);
  });

  it('marks a downstream effect completed once', async () => {
    const s = store();
    const out = propagateCausalUpdate(emptyCausalGraph(), { id: 'calendar_event', type: 'calendar_event', value: { id: 'cal-1' } });
    await saveCausalGraph(s, out.graph);
    expect(await completeCausalNode(s, 'calendar_event')).toBe(true);
    expect(await completeCausalNode(s, 'calendar_event')).toBe(false);
  });

  it('rejects malformed nodes and edges when loading untrusted persisted JSON', () => {
    const g = validateCausalGraph({
      nodes: [{ id: '../bad', type: 'x', value: 1, status: 'known', version: 1, updatedAt: 1 }],
      edges: [{ from: 'a', to: 'a', effect: 'loop', enabled: true }],
    });
    expect(g.nodes).toHaveLength(0);
    expect(g.edges.some(e => e.from === e.to)).toBe(false);
    expect(g.edges).toHaveLength(4);
  });
});
