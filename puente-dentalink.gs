/* ============================================================
   Puente Dentalink → app Fichas MXF  (Google Apps Script)
   ------------------------------------------------------------
   Este archivo NO contiene claves. Se copia a un proyecto de
   Apps Script en tu cuenta de Google y las claves se guardan en
   Configuración del proyecto → Propiedades del script:
     DENTALINK_TOKEN  tu token de la API de Dentalink
     CLAVE_APP        una clave inventada por ti; la misma va en la app
     ID_DENTISTA      (opcional) tu id de profesional en Dentalink, p. ej. 3
   Publicar: Implementar → Nueva implementación → Aplicación web
     Ejecutar como: Yo · Quién tiene acceso: Cualquier persona
   La app solo recibe datos si envía la CLAVE_APP correcta.
   ============================================================ */

var API = "https://api.dentalink.healthatom.com/api/v1";

function doGet(e) {
  var p = (e && e.parameter) || {};
  var props = PropertiesService.getScriptProperties();
  try {
    if (!props.getProperty("CLAVE_APP") || p.k !== props.getProperty("CLAVE_APP")) {
      return salida({ ok: false, error: "Clave incorrecta: revisa la clave de la app en el puente y en la app." });
    }
    if (p.accion === "agenda") return salida({ ok: true, citas: agenda(p.fecha, props) });
    if (p.accion === "paciente") return salida({ ok: true, paciente: paciente(p.id) });
    return salida({ ok: false, error: "Acción desconocida." });
  } catch (err) {
    return salida({ ok: false, error: String(err && err.message || err) });
  }
}

function salida(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function llamar(url) {
  var token = PropertiesService.getScriptProperties().getProperty("DENTALINK_TOKEN");
  if (!token) throw new Error("Falta DENTALINK_TOKEN en las propiedades del puente.");
  var r = UrlFetchApp.fetch(url, {
    method: "get",
    headers: { Authorization: "Token " + token, Accept: "application/json" },
    muteHttpExceptions: true,
  });
  var code = r.getResponseCode();
  if (code === 401 || code === 403) throw new Error("Dentalink rechazó el token (" + code + ").");
  if (code >= 400) throw new Error("Dentalink respondió " + code + ": " + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

function agenda(fecha, props) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) throw new Error("Fecha inválida.");
  var q = encodeURIComponent(JSON.stringify({ fecha: { eq: fecha } }));
  var url = API + "/citas?q=" + q;
  var out = [], vueltas = 0;
  while (url && vueltas < 20) {
    var j = llamar(url);
    out = out.concat(j.data || []);
    url = j.links && j.links.next ? j.links.next : null;
    vueltas++;
  }
  var idDent = props.getProperty("ID_DENTISTA") || "3";
  return out.filter(function (c) {
    if (String(c.fecha || "").slice(0, 10) !== fecha) return false;
    if (idDent && String(c.id_dentista) !== String(idDent)) return false;
    if (Number(c.estado_anulacion) === 1) return false;
    return true;
  }).map(function (c) {
    return {
      id: c.id, id_paciente: c.id_paciente, nombre_paciente: c.nombre_paciente,
      nombre_social_paciente: c.nombre_social_paciente, fecha: c.fecha,
      hora_inicio: c.hora_inicio, hora_fin: c.hora_fin, duracion: c.duracion,
      estado_cita: c.estado_cita, nombre_tratamiento: c.nombre_tratamiento,
    };
  });
}

function paciente(id) {
  if (!/^\d+$/.test(String(id || ""))) throw new Error("Paciente inválido.");
  var d = llamar(API + "/pacientes/" + id).data || {};
  return {
    id: d.id, rut: d.rut, nombre: d.nombre, apellidos: d.apellidos,
    fecha_nacimiento: d.fecha_nacimiento, sexo: d.sexo,
    celular: d.celular, telefono: d.telefono, email: d.email,
  };
}
