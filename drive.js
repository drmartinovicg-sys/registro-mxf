/* ============================================================
   Google Drive — conexión directa desde la aplicación
   Ámbito: drive.file (solo los archivos que crea esta app).
   Estructura creada automáticamente:
     Registro Clínico MXF /
       Trauma facial /
         Juan Pérez — LeFort I (2026-07) /
            fotos…
   ============================================================ */
window.Drive = (function () {
  const SCOPE = "https://www.googleapis.com/auth/drive.file";
  const CAL_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
  const ROOT_NAME = "Registro Clínico MXF";
  const FOLDER_MIME = "application/vnd.google-apps.folder";

  let clientId = null;
  let tokenClient = null;
  let token = null;
  let tokenExp = 0;
  let scopes = "";
  let pending = 0;
  let flushing = false;
  let listener = null;

  const emit = () => listener && listener(status());

  function status() {
    if (!clientId) return { state: "nosetup", pending };
    if (token && Date.now() < tokenExp) return { state: "ready", pending };
    return { state: "off", pending };
  }

  function onChange(cb) { listener = cb; }

  /* ---------- carga del SDK de Google ---------- */
  function gisReady() {
    return new Promise((res, rej) => {
      if (window.google?.accounts?.oauth2) return res();
      let t = 0;
      const iv = setInterval(() => {
        if (window.google?.accounts?.oauth2) { clearInterval(iv); res(); }
        else if (++t > 100) { clearInterval(iv); rej(new Error("Google SDK no disponible")); }
      }, 100);
    });
  }

  let onFail = null;

  function buildClient() {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: () => {},
      error_callback: (err) => {
        console.warn("Drive auth", err && err.type);
        if (onFail) { const f = onFail; onFail = null; f(); }
      },
    });
  }

  /* ---------- token ---------- */
  function requestToken(interactive, extraScope) {
    return new Promise((res) => {
      if (!tokenClient) return res(null);
      let hecho = false;
      const cerrar = (v) => { if (!hecho) { hecho = true; onFail = null; res(v); } };

      // si el usuario cierra la ventana o Google rechaza, no dejamos la app colgada
      onFail = () => cerrar(null);
      const limite = setTimeout(() => cerrar(null), interactive ? 120000 : 8000);

      tokenClient.callback = (r) => {
        clearTimeout(limite);
        if (r.error || !r.access_token) return cerrar(null);
        token = r.access_token;
        tokenExp = Date.now() + (r.expires_in ? r.expires_in * 1000 : 3600000) - 60000;
        scopes = r.scope || (extraScope ? SCOPE + " " + extraScope : SCOPE);
        DB.set("mxf-drive-token", { token, tokenExp, scopes });
        emit();
        cerrar(token);
      };

      try {
        const cfg = { prompt: interactive ? "" : "none" };
        if (extraScope) cfg.scope = SCOPE + " " + extraScope;
        tokenClient.requestAccessToken(cfg);
      } catch {
        clearTimeout(limite);
        cerrar(null);
      }
    });
  }

  async function getToken(interactive) {
    if (token && Date.now() < tokenExp) return token;
    if (!tokenClient) return null;
    let t = await requestToken(false);
    if (!t && interactive) t = await requestToken(true);
    if (!t) { token = null; tokenExp = 0; emit(); }
    return t;
  }

  /* ---------- arranque ---------- */
  async function init() {
    clientId = await DB.get("mxf-drive-clientid");
    const saved = await DB.get("mxf-drive-token");
    if (saved && saved.tokenExp > Date.now()) { token = saved.token; tokenExp = saved.tokenExp; scopes = saved.scopes || ""; }
    const q = (await DB.get("mxf-drive-queue")) || [];
    pending = q.length;
    if (clientId) {
      try { await gisReady(); buildClient(); await getToken(false); }
      catch (e) { console.error("Drive init", e); }
    }
    emit();
    return status();
  }

  async function saveClientId(id) {
    if (!/\.apps\.googleusercontent\.com$/.test(id)) return false;
    clientId = id;
    await DB.set("mxf-drive-clientid", id);
    try { await gisReady(); buildClient(); } catch { /* ok */ }
    emit();
    return true;
  }

  async function connect() {
    if (!clientId) return false;
    if (!tokenClient) {
      try { await gisReady(); buildClient(); } catch { return false; }
    }
    // Directo a la ventana de Google: cualquier espera previa rompe el vínculo
    // con el toque del usuario y Safari bloquea la ventana emergente.
    const t = await requestToken(true);
    return !!t;
  }

  function disconnect() {
    if (token) { try { google.accounts.oauth2.revoke(token); } catch { /* ok */ } }
    token = null; tokenExp = 0;
    DB.del("mxf-drive-token");
    emit();
  }

  /* ---------- calendario (solo lectura) ---------- */
  const hasCal = () => !!(token && Date.now() < tokenExp && scopes.includes(CAL_SCOPE));
  async function calToken(interactive) {
    if (hasCal()) return token;
    if (!clientId) return null;
    if (!tokenClient) { try { await gisReady(); buildClient(); } catch { return null; } }
    let t = await requestToken(false, CAL_SCOPE);
    if ((!t || !hasCal()) && interactive) t = await requestToken(true, CAL_SCOPE);
    return hasCal() ? t : null;
  }
  async function calApi(path) {
    const t = await calToken(false);
    if (!t) { const e = new Error("calendar-permiso"); e.code = "permiso"; throw e; }
    const r = await fetch("https://www.googleapis.com/calendar/v3/" + path, { headers: { Authorization: "Bearer " + t } });
    if (r.status === 401) { scopes = ""; const e = new Error("calendar-permiso"); e.code = "permiso"; throw e; }
    if (r.status === 403) {
      let j = null; try { j = await r.json(); } catch { /* ok */ }
      const txt = JSON.stringify(j || {});
      if (/accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(txt)) {
        const e = new Error("calendar-api"); e.code = "api";
        const m = txt.match(/project[ =:"]*(\d{6,})/i) || String(clientId || "").match(/^(\d{6,})-/);
        e.proyecto = m ? m[1] : ""; throw e;
      }
      scopes = ""; const e = new Error("calendar-permiso"); e.code = "permiso"; throw e;
    }
    if (!r.ok) throw new Error("Google Calendar respondió " + r.status);
    return r.json();
  }

  /* ---------- llamadas a la API ---------- */
  async function api(url, opts = {}) {
    const t = await getToken(false);
    if (!t) throw new Error("sin token");
    const r = await fetch(url, {
      ...opts,
      headers: { Authorization: "Bearer " + t, ...(opts.headers || {}) },
    });
    if (r.status === 401) { token = null; tokenExp = 0; emit(); throw new Error("token vencido"); }
    if (!r.ok) throw new Error("Drive " + r.status);
    return r.json();
  }

  async function findFolder(name, parentId) {
    const q = [
      `mimeType='${FOLDER_MIME}'`,
      `name='${name.replace(/'/g, "\\'")}'`,
      "trashed=false",
      parentId ? `'${parentId}' in parents` : "'root' in parents",
    ].join(" and ");
    const r = await api(
      "https://www.googleapis.com/drive/v3/files?q=" +
        encodeURIComponent(q) + "&fields=files(id,webViewLink)&pageSize=1"
    );
    return r.files && r.files[0] ? r.files[0] : null;
  }

  async function makeFolder(name, parentId) {
    return api("https://www.googleapis.com/drive/v3/files?fields=id,webViewLink", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    });
  }

  async function ensureFolder(cacheKey, name, parentId) {
    const cached = await DB.get(cacheKey);
    if (cached) {
      try {
        await api(`https://www.googleapis.com/drive/v3/files/${cached.id}?fields=id,trashed`);
        return cached;
      } catch { /* se recrea abajo */ }
    }
    const found = (await findFolder(name, parentId)) || (await makeFolder(name, parentId));
    const rec = {
      id: found.id,
      url: found.webViewLink || `https://drive.google.com/drive/folders/${found.id}`,
      nombre: name,
    };
    await DB.set(cacheKey, rec);
    return rec;
  }

  const ensureRoot = () => ensureFolder("mxf-drive-root", ROOT_NAME, null);

  // rama de procedencia: «Pacientes HOSMIL» / «Pacientes Consulta Dr. Martinovic»
  async function ensureBranch(procId, procLabel) {
    const root = await ensureRoot();
    return ensureFolder(`mxf-drive-proc:${procId}`, procLabel, root.id);
  }

  async function ensureCategory(procId, procLabel, catId, catLabel) {
    const rama = await ensureBranch(procId, procLabel);
    return ensureFolder(`mxf-drive-cat:${procId}:${catId}`, catLabel, rama.id);
  }

  // Crea de una vez las carpetas de las nueve categorías, para que la
  // estructura quede completa aunque todavía no haya pacientes.
  async function ensureAllCategories(forzar) {
    const cats = window.MXF_CATS || [];
    const procs = window.MXF_PROCS || [];
    if (!cats.length || !procs.length) return 0;
    if (!forzar && (await DB.get("mxf-drive-cats-ok-v2"))) return 0;
    const total = cats.length * procs.length;
    let creadas = 0;
    for (const x of procs) {
      for (const c of cats) {
        try { await ensureCategory(x.id, x.label, c.id, c.label); creadas++; }
        catch (e) { console.error(`${x.label} / ${c.label}`, e); }
      }
    }
    if (creadas === total) await DB.set("mxf-drive-cats-ok-v2", true);
    return creadas;
  }

  async function folderForPatient(procId, procLabel, catId, catLabel, nombre) {
    const cat = await ensureCategory(procId, procLabel, catId, catLabel);
    const found = (await findFolder(nombre, cat.id)) || (await makeFolder(nombre, cat.id));
    return {
      id: found.id,
      url: found.webViewLink || `https://drive.google.com/drive/folders/${found.id}`,
      nombre,
    };
  }

  async function uploadImage(folderId, name, dataUrl) {
    if (!folderId) throw new Error("sin carpeta de destino");
    const t = await getToken(false);
    if (!t) throw new Error("sin token");
    const mime = (dataUrl.match(/^data:([^;]+);/) || [])[1] || "image/jpeg";
    const base64 = dataUrl.split(",")[1];
    const boundary = "mxf" + Math.random().toString(36).slice(2);
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      JSON.stringify({ name, parents: [folderId] }) +
      `\r\n--${boundary}\r\nContent-Type: ${mime}\r\n` +
      `Content-Transfer-Encoding: base64\r\n\r\n${base64}\r\n--${boundary}--`;
    const r = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + t,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    if (r.status === 401) { token = null; tokenExp = 0; emit(); throw new Error("token vencido"); }
    if (!r.ok) throw new Error("subida " + r.status);
    return r.json();
  }

  // Archivos grandes (presentaciones): subida reanudable de Drive, sin pasar a base64.
  async function uploadBlob(folderId, name, blob, mime) {
    if (!folderId) throw new Error("sin carpeta de destino");
    const t = await getToken(false);
    if (!t) throw new Error("sin token");
    const type = mime || blob.type || "application/octet-stream";
    const init = await fetch(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + t,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": type,
        },
        body: JSON.stringify({ name, parents: [folderId] }),
      }
    );
    if (init.status === 401) { token = null; tokenExp = 0; emit(); throw new Error("token vencido"); }
    if (!init.ok) throw new Error("inicio de subida " + init.status);
    const loc = init.headers.get("Location");
    if (!loc) throw new Error("Drive no entregó la dirección de subida");
    const r = await fetch(loc, { method: "PUT", headers: { "Content-Type": type }, body: blob });
    if (r.status === 401) { token = null; tokenExp = 0; emit(); throw new Error("token vencido"); }
    if (!r.ok) throw new Error("subida " + r.status);
    return r.json();
  }

  /* ---------- diagnóstico ---------- */
  async function diagnose() {
    const log = [];
    const paso = async (etiqueta, fn) => {
      try {
        const r = await fn();
        log.push(`✓ ${etiqueta}: ${r}`);
        return r;
      } catch (e) {
        log.push(`✗ ${etiqueta}: ${e.message}`);
        throw e;
      }
    };

    try {
      await paso("token", async () => {
        const t = await getToken(false);
        if (!t) throw new Error("sin token — reconecta");
        return "ok";
      });

      const root = await paso("carpeta raíz", async () => {
        const r = await ensureRoot();
        return r.id ? r.id.slice(0, 12) + "…" : "SIN ID";
      });

      await paso("carpeta procedencia", async () => {
        const r = await ensureBranch("hosmil", "Pacientes HOSMIL");
        return r.id ? r.id.slice(0, 12) + "…" : "SIN ID";
      });

      await paso("carpeta categoría", async () => {
        const c = await ensureCategory("hosmil", "Pacientes HOSMIL", "trauma", "Trauma facial");
        return c.id ? c.id.slice(0, 12) + "…" : "SIN ID";
      });

      await paso("carpeta paciente", async () => {
        const f = await folderForPatient("hosmil", "Pacientes HOSMIL", "trauma", "Trauma facial", "PRUEBA — borrar");
        if (!f.id) throw new Error("carpeta sin id");
        return f.id.slice(0, 12) + "…";
      });

      const folder = await folderForPatient("hosmil", "Pacientes HOSMIL", "trauma", "Trauma facial", "PRUEBA — borrar");
      let archivoId = null;

      await paso("subir imagen de prueba", async () => {
        const px =
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        const r = await uploadImage(folder.id, "prueba.png", px);
        archivoId = r.id;
        return archivoId ? archivoId.slice(0, 12) + "…" : "SIN ID";
      });

      await paso("verificar ubicación", async () => {
        if (!archivoId) return "sin archivo que verificar";
        const info = await api(
          `https://www.googleapis.com/drive/v3/files/${archivoId}?fields=id,name,parents`
        );
        const padres = info.parents || [];
        if (!padres.length) return "SIN PADRE — quedó en la raíz";
        if (padres[0] === folder.id) return "correcta";
        return `padre inesperado ${padres[0].slice(0, 12)}… (esperado ${folder.id.slice(0, 12)}…)`;
      });
    } catch { /* ya quedó registrado en el log */ }

    return log.join("\n");
  }
  async function enqueue(patientId, photoId) {
    const q = (await DB.get("mxf-drive-queue")) || [];
    if (!q.some((x) => x.photoId === photoId)) q.push({ patientId, photoId });
    await DB.set("mxf-drive-queue", q);
    pending = q.length;
    emit();
  }

  async function enqueueFile(patientId, fileId) {
    const q = (await DB.get("mxf-drive-queue")) || [];
    if (!q.some((x) => x.fileId === fileId)) q.push({ patientId, fileId });
    await DB.set("mxf-drive-queue", q);
    pending = q.length;
    emit();
  }

  async function flush(notify) {
    if (flushing) return;
    let q = (await DB.get("mxf-drive-queue")) || [];
    if (!q.length) { pending = 0; emit(); return; }
    if (status().state !== "ready") { pending = q.length; emit(); return; }

    flushing = true;
    let subidas = 0;
    try {
      while (q.length) {
        const job = q[0];
        const patient = await DB.get(`mxf-p:${job.patientId}`);
        const photo = job.fileId ? null : await DB.get(`mxf-ph:${job.patientId}:${job.photoId}`);
        const archivo = job.fileId ? await DB.get(`mxf-f:${job.patientId}:${job.fileId}`) : null;
        if (!patient || (!photo && !archivo) || (archivo && !archivo.blob)) { q.shift(); continue; }

        let folder = patient.driveFolder;
        if (!folder || !folder.id) {
          const cats = window.MXF_CATS || [];
          const procs = window.MXF_PROCS || [];
          const cat = cats.find((c) => c.id === patient.catDx) || { id: "otro", label: "Otro" };
          const proc = procs.find((x) => x.id === (patient.procedencia || "consulta")) ||
                       { id: "consulta", label: "Pacientes Consulta Dr. Martinovic" };
          const mes = (patient.fechaCirugia || patient.creado || "").slice(0, 7);
          const nombre = `${patient.nombre}${patient.cirugia ? " — " + patient.cirugia : ""} (${mes})`;
          folder = await folderForPatient(proc.id, proc.label, cat.id, cat.label, nombre);
          await DB.set(`mxf-p:${job.patientId}`, { ...patient, driveFolder: folder });
        }

        if (archivo) {
          const stampF = (archivo.fecha || "").replace(/-/g, "");
          const res = await uploadBlob(folder.id, `${stampF}_${archivo.nombre}`, archivo.blob, archivo.tipo);
          const actual = await DB.get(`mxf-f:${job.patientId}:${job.fileId}`);
          if (actual) await DB.set(`mxf-f:${job.patientId}:${job.fileId}`, {
            ...actual,
            driveFile: { id: res.id, url: res.webViewLink || `https://drive.google.com/file/d/${res.id}/view` },
          });
        } else {
        const stamp = (photo.fecha || "").replace(/-/g, "");
        const ext = (photo.nombre || "").split(".").pop() || "jpg";
        const nombreArchivo = `${stamp}_${photo.tag.replace(/[^\wáéíóúñ-]/gi, "")}_${photo.id}.${ext}`;
        await uploadImage(folder.id, nombreArchivo, photo.data);
        }

        q.shift();
        subidas++;
        await DB.set("mxf-drive-queue", q);
        pending = q.length;
        emit();
      }
      if (subidas && notify) notify(`${subidas} ${subidas === 1 ? "archivo subido" : "archivos subidos"} a Drive`);
    } catch (e) {
      console.error("Drive flush", e);
      await DB.set("mxf-drive-queue", q);
      pending = q.length;
      emit();
    }
    flushing = false;
  }

  return {
    init, status, onChange, saveClientId, connect, disconnect, calToken, calApi,
    folderForPatient, enqueue, enqueueFile, flush, diagnose, ensureAllCategories, ensureBranch,
  };
})();
