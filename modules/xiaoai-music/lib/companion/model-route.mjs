// Only the user's current DSH default may replace a removed AuraBot selection.
// Never persist that choice or retry a turn that may already have called a tool.
export function familyModelRoute(api) {
  const config = api.config();
  const target = api.lib('core/llm.js').defaultModel(api.dsh, config);
  let llm, providers, host;
  try {
    llm = api.dsh?.llm || api.dsh?.get?.('llm');
    providers = llm?.listProviders?.();
  } catch { /* Older hosts can still select a model without a registry. */ }
  try { host = api.dsh?.get?.('agentDefaultModel')?.currentSelection?.(); } catch {}
  const route = ({ provider, model } = {}) => {
    if (!provider?.trim() || !model?.trim()) return { state: 'missing' };
    const state = !Array.isArray(providers) ? 'unknown' :
      providers.some(p => (typeof p === 'string' ? p : p?.provider || p?.id || p?.name) === provider)
        ? 'registered' : 'unavailable';
    return { provider, model, llm, config, state };
  };
  const primary = route(target || {});
  if (host && (host.provider !== primary.provider || host.model !== primary.model)) {
    const backup = route(host);
    if (backup.state !== 'missing') primary.backup = backup;
  }
  return primary;
}

export async function verifyFamilyModel({ provider, model, llm, state }) {
  if (state === 'missing' || state === 'unavailable') return false;
  try {
    // DeepSeek Account synthesizes metadata even for made-up IDs. Its signed-in
    // catalog is authoritative. Other adapters can support unlisted custom IDs.
    if (provider === 'deepseek-account' && typeof llm?.listModels === 'function') {
      const offered = await llm.listModels(provider);
      if (!offered?.length) throw new Error('当前账号的模型列表暂不可用。');
      if (!offered.some(m => (m.id || m.model) === model)) return false;
      if (typeof llm.resolveModelInfo !== 'function') return true;
    }
    if (typeof llm?.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model);
      return info?.provider === provider && (info.id || info.model) === model;
    }
    if (typeof llm?.listModels === 'function') {
      return (await llm.listModels(provider)).some(m => (m.id || m.model) === model);
    }
  } catch (error) {
    if (['NO_ADAPTER', 'UNKNOWN_MODEL'].includes(error?.code)) return false;
    throw error;
  }
  return null;
}

export async function resolveFamilyModel(route) {
  const ok = await verifyFamilyModel(route);
  if (ok !== false) return { ...route, state: ok ? 'resolved' : route.state };
  const reason = route.state === 'registered' || route.state === 'unknown' ? 'invalid' : route.state;
  if (route.backup && await verifyFamilyModel(route.backup) === true) {
    return { ...route.backup, state: 'fallback', reason };
  }
  return { ...route, state: reason };
}

export async function selectFamilyModel(api) {
  const target = await resolveFamilyModel(familyModelRoute(api));
  if (['missing', 'unavailable', 'invalid'].includes(target.state)) throw new Error('当前模型服务不可用。');
  return target;
}
