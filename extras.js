/* ============================================================
   Extras v14
   - Agenda del día: Google Calendar donde Dentalink copia las citas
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
const X_STOP = new Set(["de", "del", "la", "las", "los", "y", "da", "dos", "van", "von"]);
const xTok = (s) => xNorm(s).replace(/[^a-z0-9ñ ]/g, " ").split(" ").filter((t) => t.length >= 2 && !X_STOP.has(t));
const xTokEq = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
const pick = (o, ...ks) => { for (const k of ks) if (o && o[k] != null && o[k] !== "") return o[k]; return ""; };

/* ---------- agenda desde Google Calendar (sincronizado por Dentalink) ---------- */
window.Agenda = (function () {
  const tz = "America/Santiago";
  async function calendarios() {
    const j = await Drive.calApi("users/me/calendarList?minAccessRole=reader&maxResults=250");
    return (j.items || []).map((c) => ({ id: c.id, nombre: c.summaryOverride || c.summary || c.id }));
  }
  async function elegido() { return (await DB.get("mxf-cal-id")) || null; }
  async function elegir(cal) { await DB.set("mxf-cal-id", cal); }
  function sugerido(lista) {
    return lista.find((c) => /dentalink/i.test(c.nombre)) || lista.find((c) => /dental|mys|cl[ií]nica/i.test(c.nombre)) || null;
  }
  const hhmm = (iso) => { const m = String(iso || "").match(/T(\d{2}:\d{2})/); return m ? m[1] : ""; };
  function normEvento(e) {
    let titulo = String(e.summary || "").replace(/\s+/g, " ").trim();
    let tratamiento = "";
    const m = titulo.match(/^\[([^\]]+)\]\s*(.*)$/);
    if (m) { tratamiento = m[1].trim(); titulo = m[2].trim(); }
    const desc = String(e.description || "");
    const ds = desc.match(/Agendamiento de servicio:\s*([^\n]+)/i);
    if (!tratamiento && ds) tratamiento = ds[1].trim();
    const nota = ds ? "" : desc.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").trim();
    return {
      id: e.id,
      paciente: titulo || "(sin nombre)",
      hora: e.start && e.start.dateTime ? hhmm(e.start.dateTime) : "Día",
      horaFin: e.end && e.end.dateTime ? hhmm(e.end.dateTime) : "",
      estado: e.status === "tentative" ? "Por confirmar" : "",
      tratamiento,
      comentario: nota,
      motivo: [tratamiento, nota && xNorm(nota) !== xNorm(tratamiento) ? nota : ""].filter(Boolean).join(" · "),
    };
  }
  async function agenda(cal, fecha) {
    const key = "mxf-cal-agenda:" + fecha;
    const cache = await DB.get(key);
    try {
      const d = xParse(fecha);
      const off = -d.getTimezoneOffset();
      const sg = off >= 0 ? "+" : "-";
      const z = sg + String(Math.floor(Math.abs(off) / 60)).padStart(2, "0") + ":" + String(Math.abs(off) % 60).padStart(2, "0");
      const qs = new URLSearchParams({
        timeMin: fecha + "T00:00:00" + z, timeMax: xAddDays(fecha, 1) + "T00:00:00" + z,
        singleEvents: "true", orderBy: "startTime", maxResults: "250", timeZone: tz,
      }).toString();
      const j = await Drive.calApi("calendars/" + encodeURIComponent(cal) + "/events?" + qs);
      const citas = (j.items || []).filter((e) => e.status !== "cancelled").map(normEvento);
      await DB.set(key, { citas, at: Date.now() });
      return { citas, at: Date.now(), offline: false };
    } catch (e) {
      if (e.code) throw e;
      if (cache) return { ...cache, offline: true, error: e.message };
      throw e;
    }
  }
  return { calendarios, elegido, elegir, sugerido, agenda };
})();

/* ---------- pantalla Agenda ---------- */
function AgendaScreen({ index, onOpen, onNew, onQuick, notify }) {
  const [cal, setCal] = useState(undefined);
  const [lista, setLista] = useState(null);
  const [fecha, setFechaRaw] = useState(window.MXF_AGENDA_FECHA || xIso(new Date()));
  const setFecha = (f) => { window.MXF_AGENDA_FECHA = f; setFechaRaw(f); };
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [need, setNeed] = useState("");
  const [proyecto, setProyecto] = useState("");
  const [busy, setBusy] = useState(false);
  const [elegir, setElegir] = useState(false);
  const driveOk = Drive.status().state !== "nosetup";

  const fallo = (e) => {
    if (e.code === "permiso") setNeed("permiso");
    else if (e.code === "api") { setNeed("api"); setProyecto(e.proyecto || ""); }
    else setErr(e.message || "No pude leer el calendario.");
  };
  const cargarLista = async () => {
    setBusy(true); setErr(""); setNeed("");
    try {
      const l = await Agenda.calendarios();
      setLista(l);
      const s = Agenda.sugerido(l);
      if (!cal && s && !elegir) { await Agenda.elegir(s.id); setCal(s.id); }
      else setElegir(true);
    } catch (e) { fallo(e); }
    setBusy(false);
  };
  const load = async (f) => {
    setBusy(true); setErr(""); setNeed(""); setData(null);
    try { setData(await Agenda.agenda(cal, f)); }
    catch (e) { fallo(e); }
    setBusy(false);
  };
  useEffect(() => { Agenda.elegido().then((c) => setCal(c)); }, []);
  useEffect(() => {
    if (cal === undefined || !driveOk) return;
    if (!cal) cargarLista(); else if (!elegir) load(fecha);
  }, [cal, fecha, elegir]);

  const permitir = async () => {
    const t = await Drive.calToken(true);
    if (!t) { notify("Google no dio el permiso. Inténtalo otra vez."); return; }
    setNeed("");
    if (!cal) cargarLista(); else load(fecha);
  };

  const [links, setLinks] = useState({});
  const [buscar, setBuscar] = useState(null);
  const [q, setQ] = useState("");
  useEffect(() => { DB.get("mxf-cal-links").then((l) => setLinks(l || {})); }, []);
  const abrir = (c, id, tab) => {
    try {
      window.MXF_CITA = { id, fecha, hora: c.hora, motivo: c.motivo, tab: tab || "evo" };
      Promise.resolve(onOpen(id)).catch((e) => notify("No pude abrir la ficha: " + (e && e.message || e)));
    } catch (e) { notify("No pude abrir la ficha: " + (e && e.message || e)); }
  };
  const crearRapido = async (c) => {
    try {
    const d = emptyPatient();
    d.nombre = c.paciente; d.procedencia = "consulta";
    // sin diagnóstico todavía: va al directorio; pasa al registro cuando le pongas diagnóstico o cirugía
    d.soloContacto = true;
    if (c.motivo) d.notas = "Motivo de la cita del " + xLong(fecha) + ": " + c.motivo;
    const l = { ...links, [xNorm(c.paciente)]: d.id };
    setLinks(l); await DB.set("mxf-cal-links", l);
    window.MXF_CITA = { id: d.id, fecha, hora: c.hora, motivo: c.motivo, tab: "evo" };
    if (onQuick) await onQuick(d); else onNew(d);
    notify("Ficha creada para " + c.paciente);
    } catch (e) { notify("No pude crear la ficha: " + (e && e.message || e)); }
  };
  const vincular = async (c, e) => {
    const l = { ...links, [xNorm(c.paciente)]: e.id };
    setLinks(l); await DB.set("mxf-cal-links", l);
    setBuscar(null); setQ("");
    abrir(c, e.id);
  };
  const fichasPara = (c) => {
    const n = xNorm(c.paciente);
    const l = links[n] && index.find((e) => e.id === links[n]);
    if (l) return [l];
    const exact = index.filter((e) => xNorm(e.nombre) === n);
    if (exact.length) return exact;
    const T = xTok(c.paciente);
    if (!T.length) return [];
    const res = [];
    index.forEach((e) => {
      const E = xTok(e.nombre);
      if (!E.length) return;
      const comun = T.filter((t) => E.some((u) => xTokEq(t, u))).length;
      const menor = Math.min(T.length, E.length);
      if ((comun === menor && comun >= Math.min(2, menor)) || comun >= 2) res.push({ e, comun });
    });
    res.sort((a, b) => b.comun - a.comun);
    if (res.length > 1 && res[0].comun > res[1].comun) return [res[0].e];
    return res.map((r) => r.e).slice(0, 5);
  };
  const resultados = (texto) => {
    const T = xTok(texto);
    if (!T.length) return [];
    return index.filter((e) => { const E = xTok(e.nombre + " " + (e.rut || "")); return T.every((t) => E.some((u) => u.startsWith(t))); }).slice(0, 8);
  };
  const crear = (c) => {
    const d = emptyPatient();
    d.nombre = c.paciente; d.procedencia = "consulta";
    if (c.motivo) d.notas = "Motivo de la cita del " + xLong(fecha) + ": " + c.motivo;
    onNew(d);
  };

  if (cal === undefined) return h("div", { style: S.loading }, "Cargando…");

  const caja = (titulo, texto, ...extra) => h("div", { style: S.card },
    h("div", { style: S.cardTitle }, titulo),
    h("div", { style: { fontSize: 14, lineHeight: 1.5, marginBottom: 12 } }, texto),
    ...extra);

  if (!driveOk) return caja("Agenda de Dentalink",
    "La agenda se lee desde tu Google Calendar, donde Dentalink copia tus citas. Primero conecta la app con Google en la barra de Drive.");

  if (need === "permiso") return caja("Permiso para ver tu calendario",
    "Para mostrar tu agenda, la app necesita leer tu Google Calendar. Solo lectura: no cambia ni borra nada.",
    h("button", { className: "btn-primary", onClick: permitir }, "Dar permiso"));

  if (need === "api") return caja("Falta activar Google Calendar",
    "Google dice que Google Calendar API no está habilitada en el proyecto de tu ID de cliente" +
      (proyecto ? ", el proyecto número " + proyecto + ". En la consola de Google Cloud, revisa arriba que estés en ese proyecto (su número aparece en el Panel), habilita ahí Google Calendar API" : ". Habilítala en ese mismo proyecto") +
      " y espera unos minutos antes de tocar Reintentar.",
    proyecto && h("div", { style: { marginBottom: 12 } },
      h("a", { href: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=" + proyecto, target: "_blank", rel: "noopener" }, "Abrir Google Calendar API en ese proyecto")),
    h("button", { className: "btn-primary", onClick: () => { setNeed(""); cal ? load(fecha) : cargarLista(); } }, "Reintentar"));

  if (!cal || elegir) {
    return caja("¿Qué calendario es tu agenda de Dentalink?",
      busy ? "Buscando tus calendarios…" : err ? err : "Elige el calendario donde Dentalink copia tus citas.",
      lista && h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } },
        lista.map((c) => h("button", { key: c.id, className: c.id === cal ? "btn-primary" : "btn-ghost", style: { textAlign: "left" },
          onClick: async () => { await Agenda.elegir(c.id); setCal(c.id); setElegir(false); } }, c.nombre))),
      !lista && !busy && h("button", { className: "btn-primary", onClick: cargarLista }, "Buscar calendarios"));
  }

  const hoy = xIso(new Date());
  const citas = (data && data.citas) || [];

  return h("div", null,
    h("div", { style: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6 } },
      h("button", { className: "btn-ghost", onClick: () => setFecha(xAddDays(fecha, -1)), "aria-label": "Día anterior" }, "‹"),
      h("input", { type: "date", style: { ...S.input, width: "auto" }, value: fecha, onChange: (e) => e.target.value && setFecha(e.target.value) }),
      h("button", { className: "btn-ghost", onClick: () => setFecha(xAddDays(fecha, 1)), "aria-label": "Día siguiente" }, "›"),
      fecha !== hoy && h("button", { className: "btn-ghost", onClick: () => setFecha(hoy) }, "Hoy"),
      h("button", { className: "btn-ghost", disabled: busy, onClick: () => load(fecha) }, "Actualizar")),
    h("div", { style: { fontSize: 24, fontWeight: 700, margin: "10px 0 2px" } }, (fecha === hoy ? "Hoy, " : "") + xLong(fecha)),
    h("div", { style: { color: "#66716F", fontSize: 14, marginBottom: 14 } },
      busy ? "Leyendo la agenda…" :
      err ? err :
      citas.length ? `${citas.length} ${citas.length === 1 ? "cita" : "citas"}` :
      data ? "Sin citas este día." : "",
      data && data.offline ? " · Sin conexión: muestro la última copia guardada." : ""),
    citas.map((c) => {
      const fs = fichasPara(c);
      const f = fs.length === 1 ? fs[0] : null;
      return h("div", { key: c.id, style: { ...S.card, marginBottom: 10, display: "grid", gridTemplateColumns: "72px minmax(0,1fr)", gap: 12 } },
        h("div", null,
          h("div", { style: { fontSize: 20, fontWeight: 700, lineHeight: 1.1 } }, c.hora || "—"),
          h("div", { style: { fontSize: 12, color: "#66716F" } }, c.horaFin ? "hasta " + c.horaFin : "")),
        h("div", null,
          h("div", { style: { fontWeight: 650, fontSize: 15 } }, c.paciente),
          h("div", { style: { fontSize: 15, marginTop: 4, whiteSpace: "pre-wrap" } },
            h("span", { style: { color: "#66716F" } }, "Viene a: "),
            h("span", { style: { fontWeight: 600 } }, c.motivo || "sin motivo en la agenda")),
          (c.estado || f) && h("div", { style: { fontSize: 13, marginTop: 4 } },
            c.estado ? h("span", { style: { color: "#B3402A" } }, c.estado) : null,
            f ? h("span", { style: { color: "#16606B" } }, (c.estado ? " · " : "") + "ficha" + (f.diagnostico ? ": " + f.diagnostico : "")) : null),
          fs.length > 1 && h("div", { style: { fontSize: 13, color: "#66716F", marginTop: 8 } }, "Hay " + fs.length + " fichas parecidas. ¿Cuál es?"),
          !fs.length && h("div", { style: { fontSize: 13, color: "#66716F", marginTop: 8 } }, "No encontré una ficha con este nombre. Si ya existe con otro nombre, usa «Buscar ficha»."),
          h("div", { style: { display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 } },
            f ? h("button", { className: "btn-primary", style: { padding: "7px 14px" }, onClick: () => abrir(c, f.id, "evo") }, "Evolucionar")
              : fs.length > 1 ? fs.map((e) => h("button", { key: e.id, className: "btn-ghost", style: { padding: "7px 12px" }, onClick: () => vincular(c, e) }, e.nombre + (e.rut ? " · " + e.rut : "")))
              : h("button", { className: "btn-primary", style: { padding: "7px 14px" }, onClick: () => crearRapido(c) }, "Crear ficha y evolucionar"),
            f && h("button", { className: "btn-ghost", style: { padding: "7px 14px" }, onClick: () => abrir(c, f.id, "ficha") }, "Ver ficha"),
            !f && h("button", { className: "btn-ghost", style: { padding: "7px 14px" }, onClick: () => { setBuscar(buscar === c.id ? null : c.id); setQ(""); } }, "Buscar ficha")),
          buscar === c.id && h("div", { style: { marginTop: 10 } },
            h("input", { style: S.input, autoFocus: true, value: q, placeholder: "Apellido, nombre o RUT", onChange: (e) => setQ(e.target.value) }),
            h("div", { style: { display: "flex", flexDirection: "column", gap: 6, marginTop: 8 } },
              q.trim().length >= 2 && (resultados(q).length
                ? resultados(q).map((e) => h("button", { key: e.id, className: "btn-ghost", style: { textAlign: "left" }, onClick: () => vincular(c, e) }, e.nombre + (e.rut ? " · " + e.rut : "")))
                : h("div", { style: { fontSize: 13, color: "#66716F" } }, "No encuentro fichas con ese nombre."))))));
    }),
    h("div", { style: { textAlign: "center", marginTop: 20 } },
      h("button", { className: "link-drive", onClick: () => { setElegir(true); cargarLista(); } }, "cambiar calendario")));
}

/* ---------- motivo de la cita dentro de la ficha ---------- */
function CitaBanner({ patient }) {
  const c = window.MXF_CITA;
  if (!c || c.id !== patient.id) return null;
  return h("div", { style: { ...S.card, marginBottom: 12, borderLeft: "4px solid #16606B" } },
    h("div", { style: { fontSize: 13, color: "#66716F" } }, "Cita " + (c.fecha === xIso(new Date()) ? "de hoy" : "del " + xLong(c.fecha)) + (c.hora ? " a las " + c.hora : "")),
    h("div", { style: { fontSize: 16, fontWeight: 600, marginTop: 2, whiteSpace: "pre-wrap" } }, "Viene a: " + (c.motivo || "sin motivo en la agenda")));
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
