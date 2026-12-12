import { useCallback, useRef, useState } from "react";
import type { ConnectionProfile } from "../../app/types";
import { productBeforeNavigate } from "../product/host";
import { assertSecureEndpoint, normalizeEndpoint } from "./http";
import { loadConnectionProfiles, pairedProfile, profileNameFromEndpoint, saveConnectionProfiles, saveConnectionSettings, upsertConnectionProfile } from "./profiles";

export type ConnectionCheck = { ok: boolean; authenticated: boolean; computer?: { id: string; name: string } };
type Snapshot = { profiles: ConnectionProfile[]; active: ConnectionProfile };
export type ConnectionProfiles = ReturnType<typeof useConnectionProfiles>;

export function useConnectionProfiles(onApply: (profile: ConnectionProfile) => void) {
  const [state, setState] = useState<Snapshot>(() => {
    const profiles = loadConnectionProfiles();
    const activeId = localStorage.getItem("activeConnectionProfileId");
    return { profiles, active: profiles.find(p => p.id === activeId) ?? profiles[0] };
  });
  const latest = useRef(state);
  const writes = useRef(Promise.resolve());

  // Serialize the read/modify step too: concurrent checks must not overwrite a switch or a fresh token.
  const update = useCallback((change: (current: Snapshot) => Snapshot | null, apply = false) => {
    const pending = writes.current.then(async () => {
      const next = change(latest.current);
      if (!next) return latest.current.active;
      const { profiles, active } = next;
      if (apply) {
        assertSecureEndpoint(active.endpoint);
        if (!window.dispatchEvent(new Event(productBeforeNavigate, { cancelable: true }))) {
          throw new Error("上传未结束或草稿未保存，请稍后再切换电脑。");
        }
      }
      await saveConnectionProfiles(profiles, active.id);
      latest.current = next;
      setState(next);
      if (apply) {
        saveConnectionSettings(active.endpoint, active.token);
        onApply(active);
      }
      return active;
    });
    writes.current = pending.then(() => undefined, () => undefined);
    return pending;
  }, [onApply]);

  function selectConnectionProfile(id: string) {
    return update(({ profiles }) => {
      const active = profiles.find(p => p.id === id);
      if (!active) throw new Error("找不到这台电脑的连接档案。");
      return { profiles, active };
    }, true);
  }

  function editCurrent(edit: (profile: ConnectionProfile) => ConnectionProfile, apply: boolean) {
    return update(({ profiles, active }) => {
      if (active.id !== state.active.id || active.cacheNamespace !== state.active.cacheNamespace) throw new Error("当前连接已变化，请重试。");
      const next = edit(active);
      return { profiles: apply ? upsertConnectionProfile(profiles, next) : profiles.map(p => p.id === next.id ? next : p), active: next };
    }, apply);
  }

  function saveCurrentProfile(endpoint: string, token: string) {
    const normalized = normalizeEndpoint(endpoint);
    return editCurrent(current => {
      const same = normalizeEndpoint(current.endpoint) === normalized;
      return { ...current, name: profileNameFromEndpoint(normalized), endpoint: normalized, token,
        computerId: same ? current.computerId : undefined, computerName: same ? current.computerName : undefined,
        cacheNamespace: same && current.token === token ? current.cacheNamespace ?? current.updatedAt : crypto.randomUUID(),
        updatedAt: new Date().toISOString() };
    }, true);
  }

  function applyPairedConnection(endpoint: string, token: string, forceNew = false) {
    return editCurrent(current => pairedProfile(current, endpoint, token, forceNew), true);
  }

  function addConnectionProfile() {
    return editCurrent(() => ({ id: crypto.randomUUID(), name: "新连接", endpoint: "http://127.0.0.1:8787", token: "", updatedAt: new Date().toISOString() }), true);
  }

  function deleteConnectionProfile() {
    return update(({ profiles, active }) => {
      if (profiles.length <= 1) throw new Error("至少保留一个连接档案");
      if (active.id !== state.active.id) throw new Error("当前连接已变化，请重试。");
      const remaining = profiles.filter(p => p.id !== active.id);
      return { profiles: remaining, active: remaining[0] };
    }, true);
  }

  function renameConnectionProfile(name: string) {
    return editCurrent(current => ({ ...current, customName: name.trim() || undefined }), false);
  }

  const recordComputer = useCallback((source: ConnectionProfile, result: ConnectionCheck) => {
    const computer = result?.computer;
    if (!result?.ok || !result.authenticated || typeof computer?.id !== "string" || typeof computer.name !== "string") return;
    void update(({ profiles, active }) => {
      const profile = profiles.find(p => p.id === source.id);
      if (!profile || profile.endpoint !== source.endpoint || profile.token !== source.token || profile.cacheNamespace !== source.cacheNamespace) return null;
      if (profile.computerId === computer.id && profile.computerName === computer.name) return null;
      const next = { ...profile, computerId: computer.id, computerName: computer.name };
      return { profiles: profiles.map(p => p === profile ? next : p), active: active === profile ? next : active };
    }).catch(() => undefined); // A failed metadata write must not mark a working connection offline.
  }, [update]);

  return { ...state, selectConnectionProfile, saveCurrentProfile, addConnectionProfile, deleteConnectionProfile,
    renameConnectionProfile, applyPairedConnection, recordComputer };
}
