"use client";
import { FormEvent, useRef, useState } from "react";
import {
  MAX_ROSTER_FILES,
  MAX_ROSTER_PAYLOAD_BYTES,
  prepareDutyRosterFile,
  type BatchDutyRosterFile,
} from "@/domain/schedule/batchDutyRoster";
import { authFetch } from "@/infrastructure/auth/authFetch";
import { currentOperatingDate } from '@/domain/operating-plans/routing';
import { displayServiceDate } from '@/domain/operating-plans/viewContext';
import { readApiJson } from '@/shared/http/readApiJson';
type Pending = { licensePlate: string; vehicleTypeCode: string };
type ResultFile = {
  fileName: string;
  routeCode: string;
  rowsRead: number;
  vehicles?: number;
  status: string;
};
export function BatchDutyRosterUpload() {
  const today = currentOperatingDate(),
    [files, setFiles] = useState<File[]>([]),
    [date, setDate] = useState(today),
    [pending, setPending] = useState<Pending[]>([]),
    [types, setTypes] = useState<string[]>([]),
    [results, setResults] = useState<ResultFile[]>([]),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState(false);
  const [viewUrl, setViewUrl] = useState('');
  const preparedFiles = useRef(new WeakMap<File, BatchDutyRosterFile>());
  const send = async (mode: "preview" | "commit") => {
    if (!files.length || busy || (mode === "commit" && !ready)) return;
    setBusy(true);
    setReady(false);
    setError(false);
    setMessage(
      mode === "preview"
        ? "Đang đọc và đối soát toàn bộ bảng tài…"
        : "Đang ghi toàn bộ phiên import…",
    );
    try {
      const parsed = [];
      for (const file of files) {
        let prepared = preparedFiles.current.get(file);
        if (!prepared) {
          setMessage(`Đang đọc file ${parsed.length + 1}/${files.length}…`);
          const { parseDutyRosterSheet } = await import("@/domain/schedule/parseDutyRosterSheet");
          let workbook;
          try {
            workbook = parseDutyRosterSheet(new Uint8Array(await file.arrayBuffer()), file.name);
          } catch {
            throw new Error(`Không đọc được file ${file.name}. Hãy kiểm tra lại file Excel.`);
          }
          prepared = prepareDutyRosterFile(file.name, workbook);
          preparedFiles.current.set(file, prepared);
        }
        parsed.push(prepared);
      }
      const body = JSON.stringify({ mode, serviceDate: date, files: parsed, newVehicles: pending });
      if (new Blob([body]).size > MAX_ROSTER_PAYLOAD_BYTES) {
        throw new Error("Dữ liệu bảng tài quá lớn. Hãy giảm số file trong phiên import này.");
      }
      setMessage(mode === "preview" ? "Đang đối soát toàn bộ bảng tài…" : "Đang ghi toàn bộ phiên import…");
      const response = await authFetch("/api/v1/import/duty-roster/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      if (response.status === 413) {
        throw new Error("Dữ liệu bảng tài vượt giới hạn tải lên. Hãy giảm số file rồi đối soát lại.");
      }
      const data = await readApiJson(response);
      setResults(data.files ?? []);
      if (data.needsVehicleConfirmation) {
        setPending(
          (data.missingVehicles ?? []).map((licensePlate: string) => ({
            licensePlate,
            vehicleTypeCode:
              pending.find((x) => x.licensePlate === licensePlate)
                ?.vehicleTypeCode ?? "",
          })),
        );
        setTypes(data.vehicleTypes ?? []);
        setReady(false);
      } else if (response.ok) {
        setReady(mode === "preview");
        if (mode === "commit") {
          setViewUrl(data.visibility?.viewUrl ?? `/roster?serviceDate=${encodeURIComponent(data.serviceDate ?? date)}`);
          setFiles([]);
          setPending([]);
          setReady(false);
        }
      }
      setError(!response.ok);
      setMessage(data.message ?? data.error?.message ?? "Không thể xử lý.");
      if (data.error?.details?.length)
        setMessage(`${data.error.message}\n${data.error.details.join("\n")}`);
    } catch (e) {
      setError(true);
      setMessage(e instanceof Error ? e.message : "Không thể kết nối máy chủ.");
    } finally {
      setBusy(false);
    }
  };
  const clearPreview = () => {
    setPending([]);
    setResults([]);
    setReady(false);
    setMessage("");
    setError(false);
    setViewUrl('');
  };
  const choose = (selected: FileList | null) => {
    if (!selected) return;
    clearPreview();
    if (selected.length > MAX_ROSTER_FILES) {
      setFiles([]);
      setError(true);
      setMessage(`Mỗi phiên hỗ trợ tối đa ${MAX_ROSTER_FILES} bảng tài.`);
      return;
    }
    setFiles(Array.from(selected));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send("preview");
  };
  return (
    <article className="import-card batch-roster-card">
      <div>
        <h2>5. Import bảng tài hàng loạt</h2>
        <p>
          Chọn tối đa 50 bảng tài. Hệ thống đối soát tất cả trước và chỉ ghi khi
          toàn bộ phiên hợp lệ.
        </p>
      </div>
      <div className="import-actions">
        <button
          type="button"
          onClick={() =>
            window.open("/api/v1/import/duty-roster/template", "_self")
          }
        >
          Tải mẫu Excel
        </button>
      </div>
      <form onSubmit={submit}>
        <label>
          Ngày vận doanh{" "}
          <input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              clearPreview();
            }}
            disabled={busy}
            required
          />
        </label>
        <input
          type="file"
          accept=".xlsx,.xls"
          multiple
          disabled={busy}
          onChange={(e) => {
            choose(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
        <button className="import-submit" disabled={!files.length || busy}>
          {busy ? "Đang xử lý…" : "Kiểm tra và đối soát"}
        </button>
      </form>
      <small>Ca mặc định {displayServiceDate(today)} · Đổi ngày ca lúc 8h. Ngày trong các file phải trùng ngày chọn.</small>
      {viewUrl && <p><a href={viewUrl}>Xem Bảng tài ngày {displayServiceDate(date)}</a></p>}
      {files.length > 0 && (
        <section className="batch-file-list">
          <h3>Đã chọn {files.length} file</h3>
          {files.map((file, index) => (
            <div key={`${file.name}-${index}`}>
              <span>{file.name}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setFiles((old) => old.filter((_, i) => i !== index));
                  clearPreview();
                }}
              >
                ×
              </button>
            </div>
          ))}
        </section>
      )}
      {pending.length > 0 && (
        <section className="new-vehicle-confirm">
          <h3>Xe mới cần xác nhận ({pending.length})</h3>
          {pending.map((item, index) => (
            <label key={item.licensePlate}>
              <b>{item.licensePlate}</b>
              <select
                value={item.vehicleTypeCode}
                disabled={busy}
                onChange={(e) => {
                  setPending((old) =>
                    old.map((x, i) =>
                      i === index
                        ? { ...x, vehicleTypeCode: e.target.value }
                        : x,
                    ),
                  );
                  setReady(false);
                }}
              >
                <option value="">Chọn loại xe</option>
                {types.map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </label>
          ))}
          <button
            type="button"
            disabled={pending.some((x) => !x.vehicleTypeCode) || busy}
            onClick={() => void send("preview")}
          >
            Đối soát lại
          </button>
        </section>
      )}
      {results.length > 0 && (
        <section className="batch-preview">
          <h3>Kết quả đối soát</h3>
          <div className="batch-preview-head">
            <b>File</b>
            <b>Tuyến</b>
            <b>Số dòng</b>
            <b>Số xe</b>
            <b>Trạng thái</b>
          </div>
          {results.map((row) => (
            <div key={row.fileName}>
              <span>{row.fileName}</span>
              <span>{row.routeCode}</span>
              <span>{row.rowsRead}</span>
              <span>{row.vehicles ?? "—"}</span>
              <strong>{row.status === "valid" ? "Hợp lệ" : "Cần xử lý"}</strong>
            </div>
          ))}
        </section>
      )}
      {message && (
        <div
          className={
            error ? "import-result import-result-error" : "import-result"
          }
        >
          <p style={{ whiteSpace: "pre-line" }}>{message}</p>
        </div>
      )}
      {ready && (
        <button
          className="import-submit batch-commit"
          disabled={busy}
          onClick={() => void send("commit")}
        >
          Xác nhận import {results.length} tuyến
        </button>
      )}
    </article>
  );
}
