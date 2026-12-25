import { h } from './dom.mjs';
import { entityKey, findEntityElement } from './entity-key.mjs';
import { createOperatorClient } from '../inspector/client.mjs';

const PANEL_URL = '../inspector/panel.mjs';
const STYLES = [
  new URL('../inspector/inspector.css', import.meta.url).href,
  new URL('../styles/cockpit.css', import.meta.url).href,
];

/**
 * One shared session inspector for the active page. Cards, rows, pinned cards and the cockpit all call open() with
 * a selection {sessionId, agentId}; the panel module and its stylesheets are imported only on the first call, so a
 * dashboard that never inspects anything never requests them.
 *
 *   open(selection, {host, opener, onClose, focusFallback})  reuse the mounted panel when the host is unchanged
 *   close()                                                 close it and drop its stylesheets
 *   selection()                                             the current selection or null
 *
 * A late import, or one that finishes after close(), is discarded by a generation check.
 */
export function createInspectorSlot({ store, client, discreet, signal = null, load = () => import(PANEL_URL) }) {
  let generation = 0, mounted = null, mountedHost = null, current = null, links = null, kit = null;

  function addStyles() {
    if (links) return;
    links = STYLES.map(href => h('link', { rel: 'stylesheet', href, 'data-inspector-style': '' }));
    document.head.append(...links);
  }
  function removeStyles() {
    for (const link of links || []) link.remove();
    links = null;
  }
  // The card components the overview reuses (now line, meters, subagent rows) live as long as one mounted panel.
  function closeKit() { kit?.close(); kit = null; }
  function teardown({ keepStyles = false } = {}) {
    generation++;
    const panel = mounted;
    mounted = null; mountedHost = null; current = null;
    panel?.close();
    closeKit();
    if (!keepStyles) removeStyles();
  }

  // The focus ring on the panel title is for keyboard opens only (inspector-ux H8): the control that opened it still
  // has focus here, and `:focus-visible` says whether that focus came from the keyboard.
  const openedByOf = el => { try { return el?.matches?.(':focus-visible') ? 'keyboard' : 'pointer'; } catch { return 'pointer'; } };

  async function open(selection, { host, opener = null, onClose = () => {}, focusFallback = null, onWidth, backLabel } = {}) {
    if (!selection || !host || signal?.aborted) return;
    if (discreet?.get()) return;
    const key = entityKey(selection.sessionId, selection.agentId);
    const openedBy = openedByOf(opener || document.activeElement);
    if (mounted && mountedHost === host) {
      current = { selection, key };
      mounted.select(selection, { openedBy });
      return;
    }
    if (mounted) teardown({ keepStyles: true });
    const mine = ++generation;
    current = { selection, key };
    addStyles();
    let module;
    try {
      module = await load();
    } catch {
      if (mine === generation) { current = null; removeStyles(); }
      return;
    }
    // The import can finish after the operator moved on, left the page or turned discreet display on.
    if (mine !== generation || signal?.aborted || discreet?.get() || !host.isConnected) return;
    const target = current.selection;
    mountedHost = host;
    closeKit();
    kit = module.createOverviewComponents?.({ now: store.getServerTime }) ?? null;
    mounted = module.mountInspector(host, {
      selection: target, store, client: client ?? createOperatorClient(), signal, openedBy, onWidth, backLabel, components: kit?.components,
      getDiscreet: discreet?.get, subscribeDiscreet: discreet?.subscribe,
      restoreFocus(selected) {
        // The control that opened the inspector first; if its row was rebuilt, the row for the same entity; otherwise
        // the view's own selector.
        if (opener?.isConnected && opener !== document.body) return opener;
        const found = findEntityElement(entityKey(selected.sessionId, selected.agentId));
        if (found) return found;
        return focusFallback?.() ?? null;
      },
      onClose(info) {
        if (mine !== generation) return;
        mounted = null; mountedHost = null; current = null;
        closeKit();
        removeStyles();
        onClose(info);
      },
    });
  }

  return {
    open,
    close: () => teardown(),
    selection: () => current?.selection ?? null,
    isOpen: () => !!mounted,
  };
}
