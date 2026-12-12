import { useEffect, useRef, useState } from "react";
import { apiDelete, apiGet, apiPost, assertSecureEndpoint, buildUrl, normalizeEndpoint, toFriendlyFetchError } from "./http";
import { GatewayPanel } from "./GatewayPanel";
import { pairingCodeRejected, pairingCodeRejectedMessage, parsePairingInput } from "./pairingInput";

type Device = { id: string; name: string; createdAt: string };

export function PairingPanel({ endpoint, token, adding, onPaired }: { endpoint: string; token: string; adding: boolean; onPaired: (endpoint: string, token: string) => Promise<void> }) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (adding) panel.current?.scrollIntoView({ block: "start" });
  }, [adding]);
  const [pairingText, setPairingText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [devices, setDevices] = useState<Device[]>([]);
  const [admin, setAdmin] = useState(false);

  async function pair() {
    setBusy(true);
    setStatus("正在配对…");
    try {
      const payload = parsePairingInput(pairingText);
      if (!payload) throw new Error("请粘贴电脑上显示的配对信息");
      // A bare code belongs to whichever computer made it; adding one must never send it to the current computer.
      if (adding && !payload.endpoint) throw new Error("请粘贴电脑上生成的完整配对信息（含地址），只有配对码时不知道是哪台电脑");
      const target = normalizeEndpoint(payload.endpoint ?? endpoint);
      assertSecureEndpoint(target);
      const result = await apiPost<{ token: string }>(buildUrl(target, "/api/pairing/consume"), "", { code: payload.code, name: "手机" })
        .catch(error => { throw pairingCodeRejected(error) ? new Error(pairingCodeRejectedMessage) : error; });
      if (!result.token) throw new Error("配对响应缺少设备凭证");
      await onPaired(target, result.token);
      setPairingText("");
      setStatus("已配对，凭证已保存");
    } catch (error) { setStatus(toFriendlyFetchError(error)); }
    finally { setBusy(false); }
  }

  async function loadDevices() {
    setBusy(true);
    try {
      const data = await apiGet<{ devices: Device[]; admin: boolean }>(buildUrl(endpoint, "/api/devices"), token);
      setDevices(data.devices);
      setAdmin(data.admin);
      setStatus(data.admin ? "可撤销已配对设备" : "当前设备凭证");
    } catch (error) { setStatus(toFriendlyFetchError(error)); }
    finally { setBusy(false); }
  }

  async function revoke(id: string) {
    setBusy(true);
    try {
      await apiDelete(buildUrl(endpoint, `/api/devices/${encodeURIComponent(id)}`), token);
      setDevices(current => current.filter(device => device.id !== id));
      setStatus(admin ? "已撤销设备，连接已关闭" : "当前设备已撤销，请重新配对");
    } catch (error) { setStatus(toFriendlyFetchError(error)); }
    finally { setBusy(false); }
  }

  return <section ref={panel} className="settings-section pairing-section">
    <h3>{adding ? "添加电脑" : "配对与设备"}</h3>
    <p className="setting-description">在电脑上的 MobiCodex 网关生成配对码（也可以让 Codex 的 MobiCodex 插件生成），粘贴到这里。配对码 5 分钟内有效，只能用一次。</p>
    <label className="pairing-input"><span>配对信息</span><textarea aria-label="配对信息" value={pairingText} maxLength={4096} placeholder="粘贴电脑配对信息或一次性配对码" onChange={event => setPairingText(event.target.value)} /></label>
    <div className="settings-actions">
      <button className="action-button primary" onClick={() => void pair()} disabled={busy || !pairingText.trim()}>配对连接</button>
      <button className="action-button" onClick={() => void loadDevices()} disabled={busy || !token}>已配对设备</button>
    </div>
    {status && <p className="setting-description" role="status">{status}</p>}
    {devices.map(device => <div className="device-row" key={device.id}><span>{device.name}<small>{new Date(device.createdAt).toLocaleDateString()}</small></span><button className="action-button" disabled={busy} onClick={() => void revoke(device.id)}>撤销</button></div>)}
    <GatewayPanel endpoint={endpoint} token={token} />
  </section>;
}
