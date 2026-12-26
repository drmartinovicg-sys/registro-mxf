/* ============================================================
   Extras v13
   - Agenda del día desde Dentalink (vía puente en Google Apps Script)
   - Archivos de planificación (PPT, PPTX, Keynote, PDF) en la ficha
   Se carga antes de app.js; usa sus utilidades solo al dibujar.
   ============================================================ */
const h = React.createElement;

/* ---------- utilidades ---------- */
const xNorm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const xRut = (s) => String(s || "").replace(/[^0-9kK]/g, "").toUpperCase();
const xFmtRut = (s) => {
  const r = xRut(s);
  if (r.length < 2) return s || "";
  return r.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "-" + r.slice(-1);
};
const xIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const xParse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const xAddDays = (s, n) => { const d = xParse(s); d.setDate(d.getDate() + n); return xIso(d); };
const X_DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const X_MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const xLong = (s) => { const d = xParse(s); return `${X_DIAS[d.getDay()]} ${d.getDate()} de ${X_MESES[d.getMonth()]}`; };
const xSize = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] != null && o[k] !== "") return o[k]; return ""; };

/* ---------- puente Dentalink ---------- */
window.Dentalink = (function () {
  async function config() {
    return { url: (await DB.get("mxf-dl-url")) || "", key: (await DB.get("mxf-dl-key")) || "" };
  }
  async function save(url, key) {
    await DB.set("mxf-dl-url", url.trim());
    await DB.set("mxf-dl-key", key.trim());
  }
  async function call(params) {
    const { url, key } = await config();
    if (!url) throw new Error("Falta configurar el puente con Dentalink.");
    const qs = new URLSearchParams({ ...params, k: key }).toString();
    let r;
    try { r = await fetch(url + (url.includes("?") ? "&" : "?") + qs, { redirect: "follow" }); }
    catch (e) { throw new Error("No se pudo conectar con el puente. Revisa tu conexión o la dirección del puente."); }
    let j;
    try { j = await r.json(); } catch (e) { throw new Error("El puente no respondió como se esperaba. Revisa que esté publicado con acceso «Cualquier persona»."); }
    if (!j || j.ok === false) throw new Error((j && j.error) || "Dentalink no respondió.");
    return j;
  }
  async function agenda(fecha) {
    const cache = await DB.get("mxf-dl-agenda:" + fecha);
    try {
      const j = await call({ accion: "agenda", fecha });
      const citas = (j.citas || []).map(normCita).sort((a, b) => a.hora.localeCompare(b.hora));
      await DB.set("mxf-dl-agenda:" + fecha, { citas, at: Date.now() });
      return { citas, at: Date.now(), offline: false };
    } catch (e) {
      if (cache) return { ...cache, offline: true, error: e.message };
      throw e;
    }
  }
  async function paciente(id) {
    const j = await call({ accion: "paciente", id: String(id) });
    return j.paciente || {};
  }
  function normCita(c) {
    return {
      id: pick(c, "id", "id_cita"),
      idPaciente: pick(c, "id_paciente"),
      paciente: pick(c, "nombre_social_paciente", "nombre_paciente", "paciente"),
      fecha: pick(c, "fecha"),
      hora: String(pick(c, "hora_inicio", "hora")).slice(0, 5),
      horaFin: String(pick(c, "hora_fin")).slice(0, 5),
      duracion: pick(c, "duracion", "duracion_min"),
      estado: pick(c, "estado_cita", "estado"),
      tratamiento: pick(c, "nombre_tratamiento"),
      comentario: pick(c, "comentarios", "comentario"),
    };
  }
  return { config, save, agenda, paciente };
})();

/* ---------- pantalla Agenda ---------- */
function estadoColor(e) {
  const n = xNorm(e);
  if (n.includes("atendid")) return "#2F6B3A";
  if (n.includes("no asist") || n.includes("anul")) return "#B3402A";
  if (n.includes("confirm")) return "#3B4E8C";
  return "#66716F";
}
function AgendaScreen({ index, onOpen, onNew, notify }) {
  const [cfg, setCfg] = useState(null);
  const [fecha, setFecha] = useState(xIso(new Date()));
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [editCfg, setEditCfg] = useState(false);
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");

  useEffect(() => { Dentalink.config().then((c) => { setCfg(c); setUrl(c.url); setKey(c.key); }); }, []);
  const load = async (f) => {
    setBusy(true); setErr(""); setData(null);
    try { setData(await Dentalink.agenda(f)); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  useEffect(() => { if (cfg && cfg.url && !editCfg) load(fecha); }, [cfg, fecha, editCfg]);

  const fichaPara = (c) => {
    const n = xNorm(c.paciente);
    return index.find((e) => e.dentalinkId && String(e.dentalinkId) === String(c.idPaciente)) ||
           index.find((e) => xNorm(e.nombre) === n) || null;
  };
  const crear = async (c) => {
    notify("Trayendo datos de Dentalink…");
    const d = emptyPatient();
    d.nombre = c.paciente; d.dentalinkId = c.idPaciente; d.procedencia = "consulta";
    try {
      const p = await Dentalink.paciente(c.idPaciente);
      const nom = [pick(p, "nombre"), pick(p, "apellidos")].filter(Boolean).join(" ");
      if (nom) d.nombre = nom;
      if (pick(p, "rut")) d.rut = xFmtRut(pick(p, "rut"));
      d.telefono = pick(p, "celular", "telefono") || d.telefono;
      d.correo = pick(p, "email") || d.correo;
      const fn = String(pick(p, "fecha_nacimiento")).slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(fn)) d.nacimiento = fn;
      const sx = xNorm(pick(p, "sexo"));
      if (sx.startsWith("m")) d.sexo = "Masculino"; else if (sx.startsWith("f")) d.sexo = "Femenino";
    } catch (e) { notify("No pude traer los datos: " + e.message); }
    onNew(d);
  };

  if (!cfg) return h("div", { style: S.loading }, "Cargando…");

  if (!cfg.url || editCfg) {
    return h("div", { style: S.card },
      h("div", { style: S.cardTitle }, "Conectar con Dentalink"),
      h("div", { style: { fontSize: 14, marginBottom: 12, lineHeight: 1.5 } },
        "La agenda llega a través de un puente en tu cuenta de Google, que guarda tu clave de Dentalink fuera de la app. Pega aquí la dirección del puente y la clave que definiste en él."),
      h(Field, { label: "Dirección del puente (termina en /exec)" },
        h("input", { style: S.input, value: url, onChange: (e) => setUrl(e.target.value), placeholder: "https://script.google.com/macros/s/…/exec" })),
      h("div", { style: { height: 10 } }),
      h(Field, { label: "Clave de la app" },
        h("input", { style: S.input, value: key, onChange: (e) => setKey(e.target.value), autoComplete: "off" })),
      h("div", { style: { display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" } },
        h("button", { className: "btn-primary", disabled: !url.trim().startsWith("https://script.google.com/"),
          onClick: async () => { await Dentalink.save(url, key); const c = await Dentalink.config(); setCfg(c); setEditCfg(false); notify("Puente guardado"); } }, "Guardar"),
        cfg.url && h("button", { className: "btn-ghost", onClick: () => setEditCfg(false) }, "Cancelar")));
  }

  const hoy = xIso(new Date());
  const citas = (data && data.citas) || [];
  const resumen = {};
  citas.forEach((c) => { resumen[c.estado || "Sin estado"] = (resumen[c.estado || "Sin estado"] || 0) + 1; });

  return h("div", null,
    h("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6 } },
      h("button", { className: "btn-ghost", onClick: () => setFecha(xAddDays(fecha, -1)), "aria-label": "Día anterior" }, "‹"),
      h("input", { type: "date", style: { ...S.input, width: "auto" }, value: fecha, onChange: (e) => e.target.value && setFecha(e.target.value) }),
      h("button", { className: "btn-ghost", onClick: () => setFecha(xAddDays(fecha, 1)), "aria-label": "Día siguiente" }, "›"),
      fecha !== hoy && h("button", { className: "btn-ghost", onClick: () => setFecha(hoy) }, "Hoy"),
      h("button", { className: "btn-ghost", disabled: busy, onClick: () => load(fecha) }, "Actualizar")),
    h("div", { style: { fontSize: 24, fontWeight: 700, margin: "10px 0 2px" } }, (fecha === hoy ? "Hoy, " : "") + xLong(fecha)),
    h("div", { style: { color: "#66716F", fontSize: 14, marginBottom: 14 } },
      busy ? "Consultando Dentalink…" :
      err ? err :
      citas.length ? `${citas.length} ${citas.length === 1 ? "cita" : "citas"} · ` + Object.entries(resumen).map(([k, v]) => `${v} ${String(k).toLowerCase()}`).join(" · ") :
      data ? "Sin citas este día." : "",
      data && data.offline ? " · Sin conexión: muestro la última copia guardada." : ""),
    citas.map((c) => {
      const f = fichaPara(c);
      return h("div", { key: c.id || c.hora + c.paciente, style: { ...S.card, marginBottom: 10, display: "grid", gridTemplateColumns: "72px minmax(0,1fr)", gap: 12 } },
        h("div", null,
          h("div", { style: { fontSize: 20, fontWeight: 700, lineHeight: 1.1 } }, c.hora || "—"),
          h("div", { style: { fontSize: 12, color: "#66716F" } }, c.horaFin ? "hasta " + c.horaFin : "")),
        h("div", null,
          h("div", { style: { fontWeight: 650, fontSize: 15 } }, c.paciente),
          h("div", { style: { fontSize: 13, marginTop: 2 } },
            c.estado && h("span", { style: { color: estadoColor(c.estado), fontWeight: 600 } }, c.estado),
            c.tratamiento ? h("span", { style: { color: "#66716F" } }, " · " + c.tratamiento) : null,
            f ? h("span", { style: { color: "#16606B" } }, " · ficha" + (f.diagnostico ? ": " + f.diagnostico : "")) : null),
          h("div", { style: { display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 } },
            f ? h("button", { className: "btn-primary", style: { padding: "7px 14px" }, onClick: () => onOpen(f.id) }, "Abrir ficha")
              : h("button", { className: "btn-primary", style: { padding: "7px 14px" }, onClick: () => crear(c) }, "Crear ficha"))));
    }),
    h("div", { style: { textAlign: "center", marginTop: 20 } },
      h("button", { className: "link-drive", onClick: () => setEditCfg(true) }, "configurar puente Dentalink")));
}

/* ---------- archivos de planificación ---------- */
const FILE_ACCEPT = ".ppt,.pptx,.pps,.ppsx,.key,.pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/pdf";
const FILE_TAGS = ["Planificación quirúrgica", "Presentación de caso", "Informe", "Otro"];
function FilesTab({ patient, onUpdate, notify }) {
  const [files, setFiles] = useState({});
  const [tag, setTag] = useState(FILE_TAGS[0]);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  const ids = patient.fileIds || [];

  useEffect(() => {
    (async () => {
      const o = {};
      for (const fid of ids) { const f = await DB.get(`mxf-f:${patient.id}:${fid}`); if (f) o[fid] = f; }
      setFiles(o);
    })();
  }, [patient.id, ids.length]);

  // refresca el enlace de Drive cuando termina la subida
  useEffect(() => {
    const t = setInterval(async () => {
      const faltan = ids.filter((fid) => files[fid] && !files[fid].driveFile);
      if (!faltan.length) return;
      const o = { ...files }; let cambio = false;
      for (const fid of faltan) { const f = await DB.get(`mxf-f:${patient.id}:${fid}`); if (f && f.driveFile) { o[fid] = f; cambio = true; } }
      if (cambio) setFiles(o);
    }, 4000);
    return () => clearInterval(t);
  }, [files, ids.length]);

  const upload = async (list) => {
    setBusy(true);
    let next = [...ids]; const added = {};
    for (const file of list) {
      if (file.size > 150 * 1048576) { notify(`${file.name} pesa más de 150 MB y no se guardó.`); continue; }
      const fid = uid();
      const rec = { id: fid, tag, fecha: todayISO(), nombre: file.name, tipo: file.type || "", size: file.size, blob: file };
      const ok = await DB.set(`mxf-f:${patient.id}:${fid}`, rec);
      if (!ok) { notify(`No hubo espacio para guardar ${file.name}.`); continue; }
      next = [fid, ...next]; added[fid] = rec;
      await Drive.enqueueFile(patient.id, fid);
    }
    setFiles({ ...files, ...added });
    if (Object.keys(added).length) {
      onUpdate({ ...patient, fileIds: next });
      notify(Object.keys(added).length === 1 ? "Archivo guardado" : `${Object.keys(added).length} archivos guardados`);
      Drive.flush(notify);
    }
    setBusy(false);
    if (ref.current) ref.current.value = "";
  };
  const abrir = (f) => {
    if (!f.blob) { if (f.driveFile && f.driveFile.url) window.open(f.driveFile.url, "_blank"); return; }
    const u = URL.createObjectURL(f.blob);
    const a = document.createElement("a"); a.href = u; a.target = "_blank"; a.rel = "noopener"; a.download = f.nombre;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  };
  const compartir = async (f) => {
    try {
      const file = new File([f.blob], f.nombre, { type: f.tipo || f.blob.type || "application/octet-stream" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: f.nombre });
      else abrir(f);
    } catch (e) { if (e && e.name !== "AbortError") notify("No se pudo compartir el archivo"); }
  };
  const borrar = async (f) => {
    if (!window.confirm(`¿Quitar «${f.nombre}» de esta ficha? La copia en Drive se mantiene.`)) return;
    await DB.del(`mxf-f:${patient.id}:${f.id}`);
    const o = { ...files }; delete o[f.id]; setFiles(o);
    onUpdate({ ...patient, fileIds: ids.filter((x) => x !== f.id) });
  };

  const lista = ids.map((fid) => files[fid]).filter(Boolean);
  return h("div", null,
    h("div", { style: { ...S.card, marginBottom: 14 } },
      h("div", { style: S.cardTitle }, "Subir planificación o presentación"),
      h("div", { style: { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" } },
        h(Field, { label: "Tipo" },
          h("select", { style: S.input, value: tag, onChange: (e) => setTag(e.target.value) }, FILE_TAGS.map((t) => h("option", { key: t }, t)))),
        h("input", { ref, type: "file", accept: FILE_ACCEPT, multiple: true, style: { display: "none" },
          onChange: (e) => e.target.files.length && upload([...e.target.files]) }),
        h("button", { className: "btn-primary", disabled: busy, onClick: () => ref.current.click() }, busy ? "Guardando…" : "Elegir archivo")),
      h("div", { style: { fontSize: 12.5, color: "#66716F", marginTop: 8 } },
        "PowerPoint, Keynote o PDF, hasta 150 MB. Queda guardado en el teléfono y se sube solo a la carpeta del paciente en Drive. En el iPhone, «Elegir archivo» abre Archivos, donde están los adjuntos que guardaste.")),
    lista.length === 0 && h("div", { style: S.empty }, "Sin archivos. Sube aquí las planificaciones quirúrgicas en PowerPoint."),
    lista.map((f) => h("div", { key: f.id, style: { ...S.card, marginBottom: 10, padding: "14px 18px" } },
      h("div", { style: { fontWeight: 650, fontSize: 15, wordBreak: "break-word" } }, f.nombre),
      h("div", { style: { fontSize: 13, color: "#66716F", marginTop: 2 } },
        `${f.tag} · ${fmtDate(f.fecha)} · ${xSize(f.size || 0)} · `,
        f.driveFile ? h("span", { style: { color: "#2F6B3A" } }, "en Drive") : h("span", null, "pendiente de subir a Drive")),
      h("div", { style: { display: "flex", gap: 14, flexWrap: "wrap", marginTop: 8 } },
        f.blob && h("button", { className: "link-drive", onClick: () => abrir(f) }, "abrir"),
        f.blob && h("button", { className: "link-drive", onClick: () => compartir(f) }, "abrir en otra app"),
        f.driveFile && f.driveFile.url && h("a", { className: "link-drive", href: f.driveFile.url, target: "_blank", rel: "noreferrer" }, "ver en Drive"),
        h("button", { className: "link-danger", onClick: () => borrar(f) }, "quitar")))));
}
