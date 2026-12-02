/* =============================================================================
   Centro de Monitoreo Operativo · Aranda Service Desk · Punto UAO
   app.js — datos, KPIs, gráficos y tablas.

   FUENTES: data/casos.json y data/tareas.json (publicados por el pipeline
   CAE-data-pipeline en cada corrida de GitHub Actions).

   MODELO NUEVO (post-reestructuración de Aranda, sep-2026):
   - Ya no hay tres proyectos separados (PQRS/Servicios Financieros/CAE).
     Todos los casos vienen bajo un único Proyecto ("Punto UAO").
   - La clasificación temática ahora es 'Jerarquía' = Nivel1.Nivel2[.Nivel3][.Nivel4],
     ej. "Financiero.Matrícula financiera.Reliquidación de Matrícula Financiera".
     Nivel1 ∈ {Financiero, Académicos, PQRS, Tecnológicos, Bienestar} (confirmado
     con Natalia el 2026-sep); cualquier otro valor cae en "Otros / Histórico".
     Los casos históricos toman nivel1 de 'TIPO SERVICIO' y nivel2 de 'CATEGORÍA
     NUEVA (TIPO DE SERVICIO)', salvo los del proyecto PQRS, que van a PQRS con
     el tipo (Petición, Queja…) como nivel2. Lo calcula el pipeline, que además
     une los casos migrados al Aranda nuevo con su fecha de registro original.
     Desde 2026-10-23 los filtros, tablas y gráficos usan Categoría 1/2 del
     catálogo de servicios de Aranda (ver cat1/cat2), no nivel2/categoria.
   - ANS: el histórico trae el resultado en 'cumplimiento_ans' (A TIEMPO, EN
     RIESGO, CRITICO, VENCIDO); para el nuevo se deriva del Progreso (ver ansResultado).
   - Tareas es una fuente independiente (sin Progreso/SLA), con sus propios
     filtros y KPIs, y se cruza con Responsables por nombre (namesMatch).

   PROGRESO — "% del ANS consumido" (puede superar 100) en ambas fuentes.
     Verificado el 2026-09-30 con 524 casos del Aranda nuevo: progreso ≈
     horas transcurridas / horas de ANS × 100 (RQ-2187: 9,5 h de 160 h = 5,94).
     Antes se multiplicaba ×100 (inferido de 50 casos recién creados, con
     valores pequeños) y eso marcaba como vencidos casos que no lo estaban.
   ============================================================================= */

(function () {
  "use strict";

  /* ============================ CONFIGURACIÓN ============================ */

  const CONFIG = {
    casosSource: "data/casos.json",
    tareasSource: "data/tareas.json",
    metasSource: "data/metas.json",
    eventosSource: "data/eventos.json",
    perfilSource: "data/perfil.json",
    perfilCasosSource: "data/perfil_casos.json",
    ejecucionSource: "data/ejecucion.json",
    revisionSource: "data/revision.json",
    journeySource: "data/journey.json",
    refreshIntervalMs: 5 * 60 * 1000
  };

  const NIVEL1_CATS = ["Financiero", "Académicos", "PQRS", "Tecnológicos", "Bienestar"];
  const NIVEL1_OTROS = "Otros / Histórico";
  const NIVEL1_KEY = { "Financiero": "financiero", "Tecnológicos": "tecnologias", "Académicos": "academicos", "Bienestar": "bienestar", "PQRS": "pqrs" };
  const NIVEL1_ICON = { "Financiero": "bi-cash-coin", "Tecnológicos": "bi-cpu", "Académicos": "bi-mortarboard", "Bienestar": "bi-heart-pulse", "PQRS": "bi-chat-left-text" };

  const STATUS_COLORS = { "Normal": "#9C8C7E", "Riesgo": "#D9A441", "Critico": "#C0151A", "Vencido": "#4A0608" };
  const STATUS_LABELS = { "Normal": "Normal", "Riesgo": "Riesgo", "Critico": "Crítico", "Vencido": "Vencido" };
  const ANS_LABELS = { "Normal": "A tiempo", "Riesgo": "En riesgo", "Critico": "Crítico", "Vencido": "Vencido" };
  const ANS_COLORS = { "Normal": "#2a7a3b", "Riesgo": "#D9A441", "Critico": "#C0151A", "Vencido": "#4A0608" };
  const ANS_HISTORICO = { "A TIEMPO": "Normal", "EN RIESGO": "Riesgo", "CRITICO": "Critico", "VENCIDO": "Vencido" };

  const SERIES_PALETTE = ["#8C0F13", "#C0151A", "#D9A441", "#9C8C7E", "#4A0608", "#B5654A", "#6B5E54", "#D9B68B", "#7A1E22", "#C98A3E"];

  const VIEW_TITLES = {
    resumen: "Resumen ejecutivo",
    casos: "Casos",
    tareas: "Tareas",
    metas: "Metas y progreso",
    journey: "Journey estudiantes antiguos",
    gestion: "Seguimiento operativo"
  };

  const DT_LANG_ES = {
    search: "Buscar:", lengthMenu: "Mostrar _MENU_ registros",
    info: "Mostrando _START_ a _END_ de _TOTAL_ registros", infoEmpty: "Mostrando 0 a 0 de 0 registros",
    infoFiltered: "(filtrado de _MAX_ registros totales)", zeroRecords: "No se encontraron registros coincidentes",
    emptyTable: "No hay datos disponibles",
    paginate: { first: "Primero", last: "Último", next: "Siguiente", previous: "Anterior" },
    processing: "Procesando…"
  };

  /* ============================== ESTADO ============================== */

  const STATE = {
    rawCasos: [], rawTareas: [],
    casos: [], tareas: [],
    errorCasos: null, errorTareas: null,
    statsCasos: {}, statsTareas: {},
    lastUpdated: null, firstLoadDone: false
  };

  // Filtro de autor de Casos: solo ofrece estos gestores de CAE (pedido de Natalia,
  // 2026-09-30). Sin selección no filtra; al elegir nombres, muestra solo sus casos.
  const AUTORES_GESTORES = ["Miguel Angel Chavarro Chamorro", "Yuddy Suleima Rayo Arias", "Duvan Andrey Silva Morales",
    "Oscar Eduardo Cucuname Otero", "Harold Vanegas Muñoz"];
  // Asesores que ya no están en el CAE: se conserva todo su histórico, pero con "Solo asesores
  // del CAE" no aparecen en períodos que empiezan después de su salida (para no mostrarlos con
  // ceros). Fecha = último día de trabajo (provisional: última actividad como responsable).
  const ASESORES_HASTA = { "Duvan Andrey Silva Morales": "2026-09-30" };
  function salidaAsesor(nombre) {
    const k = Object.keys(ASESORES_HASTA).find(function (a) { return namesMatch(a, nombre); });
    return k ? ASESORES_HASTA[k] : null;
  }
  const AUTOR_OTROS = "Otros autores";
  // Clasificación del caso = resultado de ANS, para abiertos y cerrados (ver ansResultado:
  // histórico = TIEMPO RESPUESTA del archivo; nuevo = según Progreso). Abierto/cerrado es
  // otra cosa: el filtro "Condición".
  const CLASIFICACIONES = ["Vencido", "Crítico", "En riesgo", "A tiempo", "Sin dato"];
  const CASOS_FILTER = { nivel1: [], nivel2: [], nivel3: [], grupo: [], responsable: [], estado: [], fuente: [], tipoRegistro: [], condicion: [], ansReal: [],
    clasificacion: [], autor: [], nivelEstudio: [], periodicidad: [], planEstudio: [], fechaDesde: "", fechaHasta: "" };
  const TAREAS_FILTER = { tipoServicio: [], linea: [], causa: [], criterios: [], responsable: [], estado: [], fechaDesde: "", fechaHasta: "" };
  const RESP_FILTER = { responsable: [], grupo: [], nivel1: [], tipoRegistro: [], nivelEstudio: [], periodicidad: [], planEstudio: [], fechaDesde: "", fechaHasta: "" };
  const GRUPO_FILTER = { grupo: [], nivel1: [], nivelEstudio: [], periodicidad: [], planEstudio: [], fechaDesde: "", fechaHasta: "" };
  // Resumen ejecutivo: filtros propios (independientes de la pestaña Casos).
  // Las fechas también recortan las Tareas.
  const EXEC_FILTER = { nivel1: [], nivel2: [], clasificacion: [], autor: [], grupo: [], responsable: [], estado: [], condicion: [],
    tipoRegistro: [], fuente: [], nivelEstudio: [], periodicidad: [], planEstudio: [], fechaDesde: "", fechaHasta: "" };
  // Atención Prioritaria: filtros propios sobre los casos abiertos vencidos o críticos.
  const ATENCION_FILTER = { clasificacion: [], nivel1: [], nivel2: [], grupo: [], responsable: [], estado: [], nivelEstudio: [], periodicidad: [], planEstudio: [], fechaDesde: "", fechaHasta: "" };

  // Todo estado que no esté aquí cuenta como abierto, p. ej. "Validación superior" (el caso lo
  // revisa el consejo u otra instancia de la universidad: aún no está resuelto; confirmado por
  // Natalia el 2026-10-22).
  const ESTADOS_CERRADOS = ["Solucionado", "Cerrado", "Anulado"];

  const chartRegistry = {};
  const dtRegistry = {};
  let _casosActiveCat = null;     // categoría (nivel1) activa en Casos; null = todas
  let _vistaActual = "resumen";
  let _respDetalleActual = null;
  let _respDia = isoToday();       // fecha de referencia de la "Gestión" en Responsables
  let _respPeriodo = "dia";        // "dia" | "semana" (lunes a domingo) | "mes" que contiene _respDia
  let _respSoloDia = false;        // Responsables: mostrar solo quienes tuvieron gestión en el período
  let _respSoloAsesores = false;   // Responsables: mostrar solo a los asesores del CAE (AUTORES_GESTORES)
  let _respConFallidas = true;     // Responsables: contar las tareas con causa "Llamadas fallidas" (pedido de Natalia, 2026-11-11)
  function esLlamadaFallida(t) { return /llamadas? fallidas?/i.test(t.causa || ""); }
  function tareaCuentaResp(t) { return _respConFallidas || !esLlamadaFallida(t); }
  let _respDetalleTab = "casos";  // "casos" | "tareas" | "evaluacion" dentro del panel de detalle
  let TENDENCY_PERIOD = "mes";  // por meses se ve el año de histórico completo

  /* ============================ UTILIDADES ============================ */

  function esc(str) {
    if (str === null || str === undefined) return "";
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function pct(n, total) { return !total ? 0 : Math.round((n / total) * 1000) / 10; }
  // Duración en días (decimal) -> "2 d 3 h 15 min". Para los tiempos promedio.
  function fmtDuracion(dias) {
    if (dias === null || dias === undefined || isNaN(dias)) return "—";
    const min = Math.round(dias * 1440), d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
    return d + " d " + h + " h " + m + " min";
  }

  function countBy(records, field) {
    const counts = {};
    records.forEach(function (r) {
      const key = (r[field] === undefined || r[field] === null || r[field] === "") ? "Sin dato" : r[field];
      counts[key] = (counts[key] || 0) + 1;
    });
    return counts;
  }
  function topEntry(countsObj) {
    let bestKey = null, bestCount = -1;
    Object.keys(countsObj).forEach(function (k) { if (countsObj[k] > bestCount) { bestCount = countsObj[k]; bestKey = k; } });
    return bestKey === null ? { key: "—", count: 0 } : { key: bestKey, count: bestCount };
  }
  function sortedEntries(countsObj, limit) {
    const entries = Object.keys(countsObj).map(function (k) { return [k, countsObj[k]]; });
    entries.sort(function (a, b) { return b[1] - a[1]; });
    return limit ? entries.slice(0, limit) : entries;
  }
  function toChartDataDoughnut(counts, labelMap, colorMap) {
    const keys = Object.keys(counts);
    return { labels: keys.map(function (k) { return labelMap ? (labelMap[k] || k) : k; }),
      datasets: [{ data: keys.map(function (k) { return counts[k]; }),
        backgroundColor: keys.map(function (k, i) { return colorMap ? (colorMap[k] || SERIES_PALETTE[i % SERIES_PALETTE.length]) : SERIES_PALETTE[i % SERIES_PALETTE.length]; }),
        borderWidth: 0 }] };
  }
  function toChartDataBar(counts, color, limit) {
    const entries = sortedEntries(counts, limit || 10);
    return { labels: entries.map(function (e) { return e[0]; }),
      // pctTotal: total de TODAS las claves (no solo el top N), para el % de las etiquetas.
      datasets: [{ data: entries.map(function (e) { return e[1]; }), pctTotal: sumar(Object.values(counts)), backgroundColor: color || "#8C0F13", borderRadius: 4, maxBarThickness: 26 }] };
  }
  function toChartDataBarMulti(counts, limit) {
    const entries = sortedEntries(counts, limit || 10);
    return { labels: entries.map(function (e) { return e[0]; }),
      datasets: [{ data: entries.map(function (e) { return e[1]; }), pctTotal: sumar(Object.values(counts)),
        backgroundColor: entries.map(function (e, i) { return SERIES_PALETTE[i % SERIES_PALETTE.length]; }), borderRadius: 4, maxBarThickness: 26 }] };
  }

  function weekLabel(d) { return d.toLocaleDateString("es-CO", { day: "2-digit", month: "short" }); }

  function isoToday() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  function isoDe(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  const DIA_MS = 86400000;
  function diasEntre(fromISO, fechaISO) { return Math.round((new Date(fechaISO + "T00:00:00") - new Date(fromISO + "T00:00:00")) / DIA_MS); }

  // Los tres agrupadores calculan el índice del bucket directamente (sin recorrer
  // los buckets por registro): con vista diaria de un año son cientos de puntos.
  function getDailyCountsRange(records, fromISO, toISO, dateField) {
    const buckets = [], idx = {}; const cur = new Date(fromISO + "T00:00:00"), to = new Date(toISO + "T00:00:00");
    while (cur <= to) {
      const iso = isoDe(cur); idx[iso] = buckets.length;
      buckets.push({ dateStr: iso, label: cur.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "2-digit" }), count: 0 });
      cur.setDate(cur.getDate() + 1);
    }
    records.forEach(function (r) { const i = idx[r[dateField]]; if (i !== undefined) buckets[i].count++; });
    return buckets;
  }
  function getWeeklyCountsRange(records, fromISO, toISO, dateField) {
    const buckets = []; const cur = new Date(fromISO + "T00:00:00"), to = new Date(toISO + "T00:00:00");
    while (cur <= to) { buckets.push({ label: weekLabel(cur), count: 0 }); cur.setDate(cur.getDate() + 7); }
    records.forEach(function (r) {
      const fr = r[dateField]; if (!fr || fr < fromISO || fr > toISO) return;
      const i = Math.floor(diasEntre(fromISO, fr) / 7); if (buckets[i]) buckets[i].count++;
    });
    return buckets;
  }
  function getMonthlyCountsRange(records, fromISO, toISO, dateField) {
    const buckets = [], idx = {}; let yr = +fromISO.substring(0, 4), mo = +fromISO.substring(5, 7) - 1;
    const eYr = +toISO.substring(0, 4), eMo = +toISO.substring(5, 7) - 1;
    while (yr < eYr || (yr === eYr && mo <= eMo)) {
      idx[yr + "-" + String(mo + 1).padStart(2, "0")] = buckets.length;
      buckets.push({ label: new Date(yr, mo, 1).toLocaleDateString("es-CO", { month: "short", year: "2-digit" }), count: 0 });
      mo++; if (mo > 11) { mo = 0; yr++; }
    }
    records.forEach(function (r) {
      const fr = r[dateField]; if (!fr || fr < fromISO || fr > toISO) return;
      const i = idx[fr.substring(0, 7)]; if (i !== undefined) buckets[i].count++;
    });
    return buckets;
  }
  function fechaMinima(records, dateField) {
    let min = null;
    records.forEach(function (r) { const f = r[dateField]; if (f && (!min || f < min)) min = f; });
    return min;
  }
  function getYearlyCounts(records, dateField) {
    const map = {};
    records.forEach(function (r) { const fr = r[dateField]; if (!fr) return; map[fr.substring(0, 4)] = (map[fr.substring(0, 4)] || 0) + 1; });
    return Object.keys(map).sort().map(function (y) { return { label: y, count: map[y] }; });
  }
  // Rango: el de los filtros de fecha si los hay; si no, desde el primer dato
  // ('desdeMin', que el llamador pasa igual para series que comparten eje) hasta
  // hoy. El gráfico se desplaza horizontalmente (ver ajustarScrollTendencia).
  // Tope de puntos para no crear un canvas gigante: 400 días / 160 semanas.
  const MAX_PUNTOS = { "día": 400, "semana": 160 };
  // Franja horaria: casos por hora del día (00:00 a 23:00) dentro del rango de
  // fechas de los filtros. Usa '<dateField>_dt' (fecha y hora de registro); las
  // tareas no traen hora, así que para ellas no aplica.
  function getHourlyCounts(records, dateField, filterObj) {
    const buckets = [];
    for (let h = 0; h < 24; h++) buckets.push({ label: String(h).padStart(2, "0") + ":00", count: 0 });
    const desde = filterObj && filterObj.fechaDesde, hasta = filterObj && filterObj.fechaHasta;
    records.forEach(function (r) {
      const f = r[dateField], dt = r[dateField + "_dt"];
      if (!dt || String(dt).length < 13) return;
      if (desde && (f || "") < desde) return;
      if (hasta && (f || "") > hasta) return;
      const h = parseInt(String(dt).substring(11, 13), 10);
      if (h >= 0 && h < 24) buckets[h].count++;
    });
    return buckets;
  }
  function horaPico(buckets) {
    let mejor = null; buckets.forEach(function (b) { if (!mejor || b.count > mejor.count) mejor = b; });
    return mejor && mejor.count ? mejor : null;
  }
  // Opciones para el gráfico por horas: barras (apiladas si hay varias series).
  function horasOpts(apilado) {
    // Tendencia por horas: etiquetas con la cantidad (ver pctLabelsPlugin).
    const o = stackedBarOpts(); o.plugins.pctLabels = { modo: "valor" };
    return Object.assign(o, { scales: {
      x: { stacked: apilado, grid: { display: false }, title: { display: true, text: "Hora de registro" } },
      y: { stacked: apilado, beginAtZero: true, grid: gridOpts(), ticks: { precision: 0 } } } });
  }

  function getTendenciaCounts(records, period, dateField, filterObj, desdeMin) {
    if (period === "hora") return getHourlyCounts(records, dateField, filterObj);
    if (period === "año") return getYearlyCounts(records, dateField);
    const hasta = (filterObj && filterObj.fechaHasta) || isoToday();
    let desde = (filterObj && filterObj.fechaDesde) || desdeMin || fechaMinima(records, dateField) || hasta;
    if (MAX_PUNTOS[period]) {
      const tope = new Date(hasta + "T00:00:00");
      tope.setDate(tope.getDate() - (period === "día" ? MAX_PUNTOS[period] - 1 : MAX_PUNTOS[period] * 7 - 1));
      if (desde < isoDe(tope)) desde = isoDe(tope);
    }
    if (period === "día") return getDailyCountsRange(records, desde, hasta, dateField);
    if (period === "mes") return getMonthlyCountsRange(records, desde, hasta, dateField);
    return getWeeklyCountsRange(records, desde, hasta, dateField);
  }
  // Ancho del lienzo según la cantidad de puntos; se abre mostrando lo más reciente.
  function ajustarScrollTendencia(innerId, nPuntos) {
    const inner = document.getElementById(innerId); if (!inner) return;
    const wrap = inner.parentElement, pW = wrap ? wrap.clientWidth : 0;
    const px = TENDENCY_PERIOD === "día" ? 30 : 42;
    inner.style.width = Math.max(nPuntos * px, pW || 300) + "px";
    if (wrap) requestAnimationFrame(function () { wrap.scrollLeft = wrap.scrollWidth; });
  }
  // Opciones de línea para lienzos anchos: limita la resolución para no pasar el
  // máximo de ancho de canvas del navegador (~32.000 px).
  function lineOptsAncho(innerId, extra) {
    const inner = document.getElementById(innerId), w = inner ? parseInt(inner.style.width, 10) || 1000 : 1000;
    return Object.assign(lineOpts(extra), { devicePixelRatio: Math.min(window.devicePixelRatio || 1, 30000 / w) });
  }
  // conHoras: agrega "Horas" (franja horaria). Tareas no lo tiene: su export no trae hora.
  function buildPeriodBtnsHTML(conHoras) {
    const periodos = [["día", "Días"], ["semana", "Semanas"], ["mes", "Meses"], ["año", "Años"]];
    if (conHoras) periodos.push(["hora", "Horas"]);
    const activo = periodoPara(conHoras);
    return '<div class="tend-period-btns">' + periodos.map(function (p) {
      return '<button class="tend-btn' + (activo === p[0] ? ' tend-btn--active' : '') + '" data-period="' + p[0] + '"' +
        (p[0] === "hora" ? ' title="Casos por hora del día: en qué horas se registran más"' : '') + '>' + p[1] + '</button>';
    }).join("") + '</div>';
  }
  // Periodo efectivo de una vista: si no tiene "Horas" y ese está elegido, usa meses.
  function periodoPara(conHoras) { return (!conHoras && TENDENCY_PERIOD === "hora") ? "mes" : TENDENCY_PERIOD; }
  function wireTendencyBtns(container) {
    if (!container) return;
    container.querySelectorAll(".tend-btn").forEach(function (btn) {
      btn.addEventListener("click", function () { TENDENCY_PERIOD = this.getAttribute("data-period"); renderAll(); });
    });
  }

  function kpi(label, value, variant, icon, foot, extraClass) {
    return ('<div class="kpi-card kpi-card--' + variant + (extraClass ? " " + extraClass : "") + '">' +
      '<div class="kpi-label"><i class="bi ' + icon + '"></i> ' + esc(label) + '</div>' +
      '<div class="kpi-value">' + esc(value) + '</div>' +
      (foot ? '<div class="kpi-foot">' + esc(foot) + '</div>' : '') + '</div>');
  }

  // Clientes únicos: casos con cliente_id, código seudónimo que calcula el pipeline
  // (HMAC del campo Cliente con clave secreta). Se cuentan sin saber quiénes son.
  function contarClientes(records) {
    const veces = {}; let conId = 0;
    records.forEach(function (r) { if (r.cliente_id) { conId++; veces[r.cliente_id] = (veces[r.cliente_id] || 0) + 1; } });
    const ids = Object.keys(veces);
    return { unicos: ids.length, conId: conId, total: records.length, recurrentes: ids.filter(function (k) { return veces[k] > 1; }).length };
  }
  function kpiClientes(records) {
    const c = contarClientes(records);
    if (!c.conId) return kpi("Clientes únicos", "—", "info", "bi-person-vcard", "aún sin identificar (llega con la próxima sincronización)");
    return kpi("Clientes únicos", c.unicos, "info", "bi-person-vcard",
      (c.conId / c.unicos).toFixed(1).replace(".", ",") + " casos por cliente · " + c.recurrentes + " con más de un caso" +
      (c.conId < c.total ? " · " + c.conId + " de " + c.total + " casos con cliente" : ""));
  }

  function progressCellHTML(progreso, cls) {
    const p = progreso === null || progreso === undefined ? 0 : progreso;
    const pctWidth = Math.max(4, Math.min(100, p));
    return ('<div class="progress-track"><div class="progress-fill progress-fill--' + cls.toLowerCase() + '" style="width:' + pctWidth + '%"></div></div>' +
      '<div class="progress-text">' + p.toFixed(1) + '%</div>');
  }

  function nivel1ChipHTML(n1) {
    const key = NIVEL1_KEY[n1] || "otro";
    return '<span class="chip-nivel1 chip-nivel1--' + key + '">' + esc(n1 || NIVEL1_OTROS) + '</span>';
  }

  /* ====================== CLASIFICACIÓN POR PROGRESO ====================== */
  /* Umbrales confirmados con Natalia (2026-sep): Normal <90, Riesgo 90-94,
     Crítico 95-97, Vencido ≥98 — sobre el Progreso ya normalizado a "%". */
  function effectiveProgreso(r) {
    if (r.progreso_raw === null || r.progreso_raw === undefined) return 0;
    return r.progreso_raw;  // ya es % del ANS en ambas fuentes (ver cabecera)
  }
  function classify(progreso) {
    if (progreso >= 98) return "Vencido";
    if (progreso >= 95) return "Critico";
    if (progreso >= 90) return "Riesgo";
    return "Normal";
  }
  function effectiveClass(r) {
    const e = r.estado;
    if (esFueraReporte(r) || e === "Solucionado" || e === "Cerrado" || e === "Anulado") return "Normal";
    return classify(effectiveProgreso(r));
  }
  function nivel1Effective(r) {
    // "Tecnologías" (nombre anterior / de Aranda) se muestra como "Tecnológicos".
    const n1 = r.nivel1 === "Tecnologías" ? "Tecnológicos" : r.nivel1;
    return NIVEL1_CATS.indexOf(n1) !== -1 ? n1 : NIVEL1_OTROS;
  }
  // Categoría 1/2 según el catálogo de servicios de Aranda (desde 2026-10-23): Aranda tiene
  // solo dos niveles debajo del tipo de servicio; si la Categoría 1 no tiene hijos (Grados,
  // Gestión cobranzas…), la Categoría 2 la repite. Las asigna el pipeline
  // (processors/catalogo.py); "Sin especificar" = el caso no trae ese nivel, "Sin
  // clasificar" = su categoría no está en el catálogo. PQRS conserva su división:
  // Categoría 1 = tipo (Petición, Queja…), Categoría 2 = tema.
  // Datos generados antes del cambio traen categoria3 (último nivel del Excel anterior): se
  // usa como Categoría 2 hasta que corra el pipeline. Sin ningún campo: nivel2 / categoria.
  const SIN_ESPECIFICAR = "Sin especificar", SIN_CLASIFICAR = "Sin clasificar";
  function cat1(r) { return r.categoria1 || (r.nivel2 && r.nivel2 !== "N/A" ? r.nivel2 : SIN_CLASIFICAR); }
  function cat2(r) { return r.categoria3 || r.categoria2 || (r.categoria && r.categoria !== "N/A" ? r.categoria : SIN_CLASIFICAR); }
  function catDefinida(c) { return c !== SIN_ESPECIFICAR && c !== SIN_CLASIFICAR; }
  // Categoría que muestran tablas y gráficos: la Categoría 2 (el servicio final de Aranda).
  // Si el caso no la trae, su Categoría 1 + "(sin especificar)". Los temas de PQRS llevan
  // "(PQRS)" para no sumarse con el servicio del mismo nombre.
  function categoriaCaso(r) {
    const c2 = cat2(r);
    if (!catDefinida(c2)) { const c1 = cat1(r); return catDefinida(c1) ? c1 + " (sin especificar)" : c2; }
    return nivel1Effective(r) === "PQRS" ? c2 + " (PQRS)" : c2;
  }
  // Nivel de atención (pedido de Natalia, 2026-10-26): el CAE es el primer nivel; los demás
  // grupos, el segundo. Se toma el grupo responsable ACTUAL: un caso escalado cuenta en nivel 2.
  // "Gestores de CAE - Apoyo" (Apoyo CAE) también es del CAE (Natalia, 2026-11-30).
  const GRUPOS_NIVEL1 = ["Gestores de CAE", "Gestores de CAE - Apoyo"];
  const NIVELES_ATENCION = ["Nivel 1 · CAE", "Nivel 2 · Otras áreas"];
  /* Perfil del estudiante por caso (data/perfil_casos.json; decisiones de Natalia del 2026-10-28 y
     2026-10-30 para que todo responda a los filtros): nivel, periodicidad, beneficio, convocatoria
     y plan de estudio. Sin dato del estudiante = "Sin dato". */
  const SIN_DATO_PERFIL = "Sin dato";
  const CAMPO_PERFIL_CASO = { nivel: "nivel_estudio", periodicidad: "periodicidad", beneficio: "beneficio", convocatoria: "convocatoria", plan: "plan_estudio" };
  function anotarPerfilCasos() {
    const P = STATE.perfilCasos;
    const campos = P && P.campos ? P.campos : [];
    STATE.rawCasos.forEach(function (r) {
      const f = P && P.casos ? P.casos[r.llave] : null;
      Object.keys(CAMPO_PERFIL_CASO).forEach(function (k) {
        const i = campos.indexOf(k);
        r[CAMPO_PERFIL_CASO[k]] = f && i !== -1 ? P.valores[k][f[i]] : SIN_DATO_PERFIL;
      });
    });
  }
  // ¿El archivo por caso trae este campo? (si no, el gráfico usa los conteos de perfil.json).
  function perfilCasoTiene(campo) { const P = STATE.perfilCasos; return !!(P && P.campos && P.campos.indexOf(campo) !== -1); }
  function pasaPerfilCaso(f, r) {
    if (f.nivelEstudio && f.nivelEstudio.length && f.nivelEstudio.indexOf(r.nivel_estudio) === -1) return false;
    if (f.periodicidad && f.periodicidad.length && f.periodicidad.indexOf(r.periodicidad) === -1) return false;
    if (f.planEstudio && f.planEstudio.length && f.planEstudio.indexOf(r.plan_estudio) === -1) return false;
    return true;
  }
  function dropsPerfil(filterObj) {
    const P = STATE.perfilCasos; if (!P || !P.valores) return "";
    const opciones = function (k) { return P.valores[k].filter(function (v) { return v !== SIN_DATO_PERFIL; }).sort().concat([SIN_DATO_PERFIL]); };
    return buildMsDropHTML("nivelEstudio", "Nivel de estudio", "bi-mortarboard", opciones("nivel"), filterObj) +
      buildMsDropHTML("periodicidad", "Periodicidad", "bi-calendar3", opciones("periodicidad"), filterObj) +
      (P.valores.plan ? buildMsDropHTML("planEstudio", "Plan de estudio", "bi-journal-text", opciones("plan"), filterObj) : "");
  }
  function nivelAtencion(r) { return GRUPOS_NIVEL1.indexOf(r.grupo_responsable) !== -1 ? NIVELES_ATENCION[0] : NIVELES_ATENCION[1]; }
  // "Fuera del reporte": el caso dejó de venir en el export de Aranda (normalmente porque
  // se escaló a un grupo que no está en el reporte). Se conserva con su último estado
  // conocido, pero ese estado ya no es confiable: no cuenta como abierto ni como cerrado.
  // Lo marca el pipeline (fuera_export_desde) y se quita solo si el caso vuelve.
  const CONDICIONES = ["Abiertos", "Cerrados", "Fuera del reporte"];
  function esFueraReporte(r) { return !!r.fuera_export_desde; }
  function esAbierto(r) { return !esFueraReporte(r) && ESTADOS_CERRADOS.indexOf(r.estado) === -1; }
  function esCerrado(r) { return !esFueraReporte(r) && ESTADOS_CERRADOS.indexOf(r.estado) !== -1; }
  function condicionCaso(r) { return esFueraReporte(r) ? "Fuera del reporte" : esAbierto(r) ? "Abiertos" : "Cerrados"; }
  const CLASIF_LABEL = { Vencido: "Vencido", Critico: "Crítico", Riesgo: "En riesgo", Normal: "A tiempo", SinDato: "Sin dato" };
  // Clasificación del caso, con las mismas reglas que las tarjetas:
  //   - abiertos: clasifAbierto (vencido por Progreso o por fecha, como "Vencidos abiertos");
  //   - cerrados: Vencido solo si la Condición real de ANS es Incumplido (como "Vencidos
  //     cerrados"); si es Cumplido, el nivel del Progreso / TIEMPO RESPUESTA sin llegar a Vencido;
  //     si no hay datos para la Condición real, "Sin dato".
  function clasificacionCaso(r) {
    if (esAbierto(r)) return CLASIF_LABEL[clasifAbierto(r)];
    const real = ansReal(r);
    if (real === "Incumplido") return CLASIF_LABEL.Vencido;
    if (real === "Sin dato") return CLASIF_LABEL.SinDato;
    const base = ansResultado(r);
    return CLASIF_LABEL[base === "Vencido" ? "Normal" : base];
  }
  const CLASIF_PILL = { "Vencido": "vencido", "Crítico": "critico", "En riesgo": "riesgo", "A tiempo": "normal" };
  function clasificacionPillHTML(c) {
    return CLASIF_PILL[c] ? '<span class="status-pill status-pill--' + CLASIF_PILL[c] + '">' + esc(c) + '</span>' : '<span class="area-chip">' + esc(c) + '</span>';
  }
  // Autor -> uno de los gestores (sin importar tildes/mayúsculas) o "Otros autores". Se memoriza por caso.
  const _autoresNorm = {};
  function autorGrupo(r) {
    if (r._autorGrupo === undefined) {
      if (!_autoresNorm._listo) { AUTORES_GESTORES.forEach(function (a) { _autoresNorm[normalizeName(a)] = a; }); _autoresNorm._listo = true; }
      r._autorGrupo = _autoresNorm[normalizeName(r.autor)] || AUTOR_OTROS;
    }
    return r._autorGrupo;
  }
  // Las cuatro categorías fijas, más "Otros / Histórico" solo si algún caso cae ahí.
  function catsPresentes() {
    const hayOtros = STATE.rawCasos.some(function (r) { return nivel1Effective(r) === NIVEL1_OTROS; });
    return hayOtros ? NIVEL1_CATS.concat([NIVEL1_OTROS]) : NIVEL1_CATS.slice();
  }
  // Resultado de ANS del caso: histórico = columna TIEMPO RESPUESTA; nuevo = según Progreso.
  function ansResultado(r) {
    if (r.fuente === "historico" && ANS_HISTORICO[r.cumplimiento_ans]) return ANS_HISTORICO[r.cumplimiento_ans];
    return classify(effectiveProgreso(r));
  }

  /* ====================== CONDICIÓN REAL DE ANS ======================
     Indicador oficial de cumplimiento de ANS (pedido de Natalia, 2026-10-01):
     compara la fecha de atención REAL con la fecha de atención ESTIMADA.
       - Cumplido / Incumplido: el caso tiene fecha real; real <= estimada.
       - Vencido sin atender / En plazo: sin fecha real y abierto; ya pasó o no la estimada.
       - Sin fecha real cerrado: se usa el TIEMPO RESPUESTA del histórico (históricos y
         migrados); si tampoco hay, "Sin dato" (no cuenta en el %).
     Con hora cuando el pipeline la trae (_dt); si a alguna le falta, se compara por día.
     La "Clasificación" por Progreso (riesgo de los abiertos) sigue aparte. */
  const ANS_REAL = ["Cumplido", "Incumplido", "Vencido sin atender", "En plazo", "Sin dato"];
  const ANS_REAL_COLORS = { "Cumplido": "#2a7a3b", "Incumplido": "#C0151A", "Vencido sin atender": "#4A0608", "En plazo": "#D9A441", "Sin dato": "#D9CFC6" };
  const ANS_REAL_PILL = { "Cumplido": "normal", "Incumplido": "critico", "Vencido sin atender": "vencido", "En plazo": "riesgo" };
  function ahoraISO() {
    const d = new Date(), p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  function fechaValida(v) { return v && v !== "N/A" ? String(v) : null; }
  // "2026-09-21T17:52:22" -> "2026-09-21 17:52" (o solo la fecha si no trae hora).
  function fechaHoraTxt(v, type) {
    const s = fechaValida(v); if (!s) return type === "display" ? "—" : "";
    return type === "display" ? esc(s.slice(0, 16).replace("T", " ")) : s;
  }
  // <0 si a es antes que b. Si alguna no trae hora, compara solo el día.
  function compararFechas(a, b) {
    if (a.indexOf("T") === -1 || b.indexOf("T") === -1) { a = a.slice(0, 10); b = b.slice(0, 10); }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function ansReal(r) {
    if (r._ansReal !== undefined) return r._ansReal;
    const real = fechaValida(r.fecha_atencion_real_dt) || fechaValida(r.fecha_atencion_real);
    const est = fechaValida(r.fecha_estimada_solucion_dt) || fechaValida(r.fecha_estimada_solucion);
    const hist = r.fuente === "historico" ? r.cumplimiento_ans : r.cumplimiento_ans_historico;
    let res;
    if (real && est) res = compararFechas(real, est) <= 0 ? "Cumplido" : "Incumplido";
    else if (!real && esAbierto(r)) res = est ? (compararFechas(ahoraISO(), est) > 0 ? "Vencido sin atender" : "En plazo") : "Sin dato";
    else if (hist && ANS_HISTORICO[hist]) res = hist === "VENCIDO" ? "Incumplido" : "Cumplido";
    else res = "Sin dato";
    // Abiertos: depende de la hora actual, no se memoriza.
    if (!esAbierto(r)) r._ansReal = res;
    return res;
  }
  function ansRealFuera(res) { return res === "Incumplido" || res === "Vencido sin atender"; }
  // % de cumplimiento: Cumplido sobre los casos con resultado (sin "En plazo" ni "Sin dato").
  function pctCumplimiento(cnt) { return pct(cnt["Cumplido"], cnt["Cumplido"] + cnt["Incumplido"] + cnt["Vencido sin atender"]); }
  function contadorAnsReal() { const o = {}; ANS_REAL.forEach(function (k) { o[k] = 0; }); return o; }
  function ansRealPillHTML(c) {
    return ANS_REAL_PILL[c] ? '<span class="status-pill status-pill--' + ANS_REAL_PILL[c] + '">' + esc(c) + '</span>' : '<span class="area-chip">' + esc(c) + '</span>';
  }

  /* ====================== NOMBRES (cruce Casos ↔ Tareas) ====================== */
  const ACCENT_MAP = { "á": "a", "é": "e", "í": "i", "ó": "o", "ú": "u", "ñ": "n", "ü": "u" };
  function normalizeName(s) {
    return (s || "").toString().toLowerCase().replace(/[áéíóúñü]/g, function (c) { return ACCENT_MAP[c] || c; }).replace(/\s+/g, " ").trim();
  }
  function namesMatch(a, b) {
    const na = normalizeName(a), nb = normalizeName(b);
    if (!na || !nb) return false;
    if (na === nb) return true;
    return na.indexOf(nb) === 0 || nb.indexOf(na) === 0;
  }

  /* ====================== FILTROS: dropdown multi-select genérico ====================== */

  // Filtros de selección múltiple. Valor del filtro:
  //   []            -> Todos (sin filtrar): todas las casillas aparecen marcadas.
  //   [MS_NINGUNO]  -> el usuario desmarcó todo: no coincide nada.
  //   [a, b, …]     -> solo esos valores.
  // Así se puede partir de "Todos" y desmarcar los que sobran.
  const MS_NINGUNO = "\u0000ninguno";
  function buildMsDropHTML(key, label, icon, options, filterObj) {
    const sel = filterObj[key] || [];
    const todos = sel.length === 0, ninguno = sel.length === 1 && sel[0] === MS_NINGUNO;
    const marcadas = todos ? options.length : ninguno ? 0 : sel.filter(function (v) { return options.indexOf(v) !== -1; }).length;
    const badgeVis = (!todos && marcadas < options.length) ? "" : "display:none";
    const optsHtml = options.map(function (opt) {
      const checked = (todos || (!ninguno && sel.indexOf(opt) !== -1)) ? " checked" : "";
      return '<label class="ms-opt"><input type="checkbox" class="ms-cb" value="' + esc(opt) + '"' + checked + '><span>' + esc(opt) + '</span></label>';
    }).join("");
    const allChecked = (todos || (options.length > 0 && marcadas === options.length)) ? " checked" : "";
    return ('<div class="ms-drop" data-key="' + key + '">' +
      '<button class="ms-toggle" type="button"><i class="bi ' + icon + '"></i><span class="ms-label">' + label + '</span>' +
      '<span class="ms-badge" style="' + badgeVis + '">' + marcadas + '</span><i class="bi bi-chevron-down ms-chevron"></i></button>' +
      '<div class="ms-panel" hidden><input class="ms-search" type="text" placeholder="Buscar…" autocomplete="off">' +
      '<div class="ms-opts-wrap"><label class="ms-opt ms-opt--all"><input type="checkbox" class="ms-cb-all"' + allChecked + '><span>Todos</span></label>' +
      optsHtml + '</div></div></div>');
  }

  function wireFilterBar(containerId, dropsId, filterObj, onChange, dateIds) {
    const bar = document.getElementById(dropsId);
    if (bar) {
      bar.querySelectorAll(".ms-drop").forEach(function (drop) {
        const key = drop.getAttribute("data-key");
        const toggle = drop.querySelector(".ms-toggle"), panel = drop.querySelector(".ms-panel");
        const searchEl = drop.querySelector(".ms-search"), allCb = drop.querySelector(".ms-cb-all"), badge = drop.querySelector(".ms-badge");
        toggle.addEventListener("click", function (e) {
          e.stopPropagation();
          const isOpen = !panel.hidden;
          closeAllDropdowns();
          if (!isOpen) { panel.hidden = false; drop.classList.add("is-open"); if (searchEl) { searchEl.value = ""; filterDropOptions(drop, ""); searchEl.focus(); } }
        });
        panel.addEventListener("click", function (e) { e.stopPropagation(); });
        if (searchEl) { searchEl.addEventListener("input", function () { filterDropOptions(drop, this.value); }); searchEl.addEventListener("click", function (e) { e.stopPropagation(); }); }
        // "Todos": marcado = sin filtro (todas las casillas); desmarcado = ninguna.
        if (allCb) allCb.addEventListener("change", function () {
          const marcar = this.checked;
          drop.querySelectorAll(".ms-cb").forEach(function (cb) { cb.checked = marcar; });
          filterObj[key] = marcar ? [] : [MS_NINGUNO];
          badge.textContent = "0"; badge.style.display = marcar ? "none" : "";
          onChange();
        });
        drop.querySelectorAll(".ms-cb").forEach(function (cb) {
          cb.addEventListener("change", function () {
            const vals = []; drop.querySelectorAll(".ms-cb:checked").forEach(function (c) { vals.push(c.value); });
            const totalOpts = drop.querySelectorAll(".ms-cb").length;
            filterObj[key] = vals.length === totalOpts ? [] : vals.length === 0 ? [MS_NINGUNO] : vals;
            if (allCb) allCb.checked = vals.length === totalOpts;
            badge.textContent = vals.length; badge.style.display = vals.length < totalOpts ? "" : "none";
            onChange();
          });
        });
      });
    }
    (dateIds || []).forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", function () {
        filterObj.fechaDesde = document.getElementById(dateIds[0]) ? document.getElementById(dateIds[0]).value : "";
        filterObj.fechaHasta = document.getElementById(dateIds[1]) ? document.getElementById(dateIds[1]).value : "";
        onChange();
      });
    });
    if (!document._gfbOutside) { document._gfbOutside = true; document.addEventListener("click", closeAllDropdowns); }
  }
  function closeAllDropdowns() {
    document.querySelectorAll(".ms-panel").forEach(function (p) { p.hidden = true; });
    document.querySelectorAll(".ms-drop").forEach(function (d) { d.classList.remove("is-open"); });
  }
  function filterDropOptions(drop, q) {
    const lower = q.toLowerCase();
    drop.querySelectorAll(".ms-opt:not(.ms-opt--all)").forEach(function (opt) { opt.style.display = opt.textContent.trim().toLowerCase().indexOf(lower) !== -1 ? "" : "none"; });
  }

  /* ====================== APLICAR FILTROS ====================== */

  function applyCasosFilter() {
    STATE.conteoCats = {};
    STATE.casos = STATE.rawCasos.filter(function (r) {
      const n1 = nivel1Effective(r);
      if (CASOS_FILTER.nivel1.length && CASOS_FILTER.nivel1.indexOf(n1) === -1) return false;
      // nivel2/3 = Categoría 1/2 del catálogo.
      if (CASOS_FILTER.nivel2.length && CASOS_FILTER.nivel2.indexOf(cat1(r)) === -1) return false;
      if (CASOS_FILTER.nivel3.length && CASOS_FILTER.nivel3.indexOf(cat2(r)) === -1) return false;
      if (CASOS_FILTER.grupo.length && CASOS_FILTER.grupo.indexOf(r.grupo_responsable) === -1) return false;
      if (CASOS_FILTER.responsable.length && CASOS_FILTER.responsable.indexOf(r.responsable) === -1) return false;
      if (CASOS_FILTER.estado.length && CASOS_FILTER.estado.indexOf(r.estado) === -1) return false;
      if (CASOS_FILTER.fuente.length && CASOS_FILTER.fuente.indexOf(r.fuente) === -1) return false;
      if (CASOS_FILTER.tipoRegistro.length && CASOS_FILTER.tipoRegistro.indexOf(r.tipo_registro) === -1) return false;
      if (CASOS_FILTER.clasificacion.length && CASOS_FILTER.clasificacion.indexOf(clasificacionCaso(r)) === -1) return false;
      if (CASOS_FILTER.ansReal.length && CASOS_FILTER.ansReal.indexOf(ansReal(r)) === -1) return false;
      if (CASOS_FILTER.autor.length && CASOS_FILTER.autor.indexOf(autorGrupo(r)) === -1) return false;
      if (!pasaPerfilCaso(CASOS_FILTER, r)) return false;
      if (CASOS_FILTER.condicion.length) {
        const cond = condicionCaso(r);
        if (CASOS_FILTER.condicion.indexOf(cond) === -1) return false;
      }
      if (CASOS_FILTER.fechaDesde && (r.fecha_registro || "") < CASOS_FILTER.fechaDesde) return false;
      if (CASOS_FILTER.fechaHasta && (r.fecha_registro || "") > CASOS_FILTER.fechaHasta) return false;
      // Conteo por categoría para el submenú (con los filtros, sin la categoría activa).
      STATE.conteoCats[n1] = (STATE.conteoCats[n1] || 0) + 1;
      if (_casosActiveCat && n1 !== _casosActiveCat) return false;
      return true;
    });
  }
  function filtrarCasosExec() {
    const f = EXEC_FILTER;
    return STATE.rawCasos.filter(function (r) {
      if (f.nivel1.length && f.nivel1.indexOf(nivel1Effective(r)) === -1) return false;
      if (f.nivel2.length && f.nivel2.indexOf(cat1(r)) === -1) return false;
      if (f.clasificacion.length && f.clasificacion.indexOf(clasificacionCaso(r)) === -1) return false;
      if (f.autor.length && f.autor.indexOf(autorGrupo(r)) === -1) return false;
      if (f.grupo.length && f.grupo.indexOf(r.grupo_responsable) === -1) return false;
      if (f.responsable.length && f.responsable.indexOf(r.responsable) === -1) return false;
      if (f.estado.length && f.estado.indexOf(r.estado) === -1) return false;
      if (f.tipoRegistro.length && f.tipoRegistro.indexOf(r.tipo_registro) === -1) return false;
      if (f.fuente.length && f.fuente.indexOf(r.fuente) === -1) return false;
      if (f.condicion.length && f.condicion.indexOf(condicionCaso(r)) === -1) return false;
      if (!pasaPerfilCaso(f, r)) return false;
      if (f.fechaDesde && (r.fecha_registro || "") < f.fechaDesde) return false;
      if (f.fechaHasta && (r.fecha_registro || "") > f.fechaHasta) return false;
      return true;
    });
  }
  function filtrarTareasExec() {
    const f = EXEC_FILTER;
    return STATE.rawTareas.filter(function (t) {
      if (f.fechaDesde && (t.fecha_creacion || "") < f.fechaDesde) return false;
      if (f.fechaHasta && (t.fecha_creacion || "") > f.fechaHasta) return false;
      return true;
    });
  }
  function applyTareasFilter() {
    STATE.tareas = STATE.rawTareas.filter(function (t) {
      if (TAREAS_FILTER.tipoServicio.length && TAREAS_FILTER.tipoServicio.indexOf(t.tipo_servicio) === -1) return false;
      if (TAREAS_FILTER.linea.length && TAREAS_FILTER.linea.indexOf(t.linea_atencion) === -1) return false;
      if (TAREAS_FILTER.causa.length && TAREAS_FILTER.causa.indexOf(t.causa) === -1) return false;
      if (TAREAS_FILTER.criterios.length && TAREAS_FILTER.criterios.indexOf(t.criterios) === -1) return false;
      if (TAREAS_FILTER.responsable.length && TAREAS_FILTER.responsable.indexOf(t.responsable) === -1) return false;
      if (TAREAS_FILTER.estado.length && TAREAS_FILTER.estado.indexOf(t.estado) === -1) return false;
      if (TAREAS_FILTER.fechaDesde && (t.fecha_creacion || "") < TAREAS_FILTER.fechaDesde) return false;
      if (TAREAS_FILTER.fechaHasta && (t.fecha_creacion || "") > TAREAS_FILTER.fechaHasta) return false;
      return true;
    });
  }

  /* ====================== ESTADÍSTICAS DE CASOS ====================== */

  function computeCasosStats(records) {
    const total = records.length;
    let vencidos = 0, criticos = 0, riesgo = 0, normal = 0, sumTiempo = 0, abiertos = 0, vencidosCerrados = 0, fueraReporte = 0;
    const vencidosPorResponsable = {}, vencidosPorCategoria = {}, porNivel1 = {};
    const ans = { Normal: 0, Riesgo: 0, Critico: 0, Vencido: 0 };
    const ansRealCnt = contadorAnsReal();
    records.forEach(function (r) {
      const cls = clasifAbierto(r);  // vencido por Progreso o por fecha (ver clasifAbierto)
      const resAns = ansResultado(r);
      const real = ansReal(r);
      // Vencidos cerrados = cerrados fuera de ANS según la Condición real de ANS.
      if (esAbierto(r)) abiertos++; else if (esFueraReporte(r)) fueraReporte++; else if (real === "Incumplido") vencidosCerrados++;
      ans[resAns]++;
      ansRealCnt[real]++;
      if (cls === "Vencido") vencidos++; else if (cls === "Critico") criticos++; else if (cls === "Riesgo") riesgo++; else normal++;
      sumTiempo += (r.tiempo_transcurrido_dias || 0);
      const n1 = nivel1Effective(r);
      if (!porNivel1[n1]) porNivel1[n1] = { total: 0, vencidos: 0, criticos: 0, riesgo: 0, abiertos: 0, vencidosCerrados: 0, ans: { Normal: 0, Riesgo: 0, Critico: 0, Vencido: 0 }, ansReal: contadorAnsReal() };
      porNivel1[n1].total++;
      if (esAbierto(r)) porNivel1[n1].abiertos++; else if (esCerrado(r) && real === "Incumplido") porNivel1[n1].vencidosCerrados++;
      porNivel1[n1].ans[resAns]++;
      porNivel1[n1].ansReal[real]++;
      if (cls === "Vencido") { porNivel1[n1].vencidos++; vencidosPorResponsable[r.responsable || "Sin asignar"] = (vencidosPorResponsable[r.responsable || "Sin asignar"] || 0) + 1; vencidosPorCategoria[categoriaCaso(r)] = (vencidosPorCategoria[categoriaCaso(r)] || 0) + 1; }
      else if (cls === "Critico") porNivel1[n1].criticos++;
      else if (cls === "Riesgo") porNivel1[n1].riesgo++;
    });
    return { total: total, vencidos: vencidos, criticos: criticos, riesgo: riesgo, normal: normal,
      abiertos: abiertos, cerrados: total - abiertos - fueraReporte, fueraReporte: fueraReporte, vencidosCerrados: vencidosCerrados, ans: ans, ansReal: ansRealCnt,
      avgTiempo: total ? sumTiempo / total : 0,  // días; se muestra con fmtDuracion
      vencidosPorResponsable: vencidosPorResponsable, vencidosPorCategoria: vencidosPorCategoria, porNivel1: porNivel1 };
  }

  // Una tarea cuenta como completada si su estado es Completada, Aprobado o Atendido.
  const ESTADOS_TAREA_COMPLETADA = ["Completada", "Aprobado", "Atendido"];
  function tareaCompletada(t) { return ESTADOS_TAREA_COMPLETADA.indexOf(t.estado) !== -1; }

  function computeTareasStats(records) {
    const total = records.length;
    let completadas = 0;
    const porCausa = {}, porLinea = {}, porResponsable = {};
    records.forEach(function (t) {
      if (tareaCompletada(t)) completadas++;
      porCausa[t.causa || "Sin causa"] = (porCausa[t.causa || "Sin causa"] || 0) + 1;
      porLinea[t.linea_atencion || "Sin canal"] = (porLinea[t.linea_atencion || "Sin canal"] || 0) + 1;
      porResponsable[t.responsable || "Sin asignar"] = (porResponsable[t.responsable || "Sin asignar"] || 0) + 1;
    });
    return { total: total, completadas: completadas, pendientes: total - completadas, porCausa: porCausa, porLinea: porLinea, porResponsable: porResponsable };
  }

  /* ============================ CHART.JS ============================ */

  function setChartDefaults() {
    if (typeof Chart === "undefined") return;
    Chart.defaults.font.family = "'Segoe UI', Tahoma, Geneva, Verdana, sans-serif";
    Chart.defaults.font.size = 11.5; Chart.defaults.color = "#4A3F38";
    Chart.register(pctLabelsPlugin);
  }

  /* --------- Etiquetas de porcentaje visibles sin pasar el cursor ---------
     Plugin global (aplica a todos los gráficos; se desactiva con
     options.plugins.pctLabels = false):
     - Donas: % de cada porción sobre el total.
     - Barras simples: "n (x%)" sobre el total del conjunto. Si el gráfico solo
       muestra el top N, dataset.pctTotal trae el total real (ver toChartDataBar).
     - Barras apiladas verticales: % de cada segmento dentro de su barra. Horizontales: el
       total por fuera y el % de cada segmento en el tooltip.
     - Barras horizontales simples: siempre por fuera de la barra.
     - Líneas: % de cada punto sobre el total de su serie en el periodo (sin "<1%").
     Una etiqueta se omite si no cabe o si se superpone con otra ya dibujada. */
  function fmtPct(v, total) {
    if (!total || !v) return null;
    const p = v / total * 100;
    return p < 1 ? "<1%" : p.toLocaleString("es-CO", { maximumFractionDigits: p < 10 ? 1 : 0 }) + "%";
  }
  function textoSobre(bg) {
    const m = /^#([0-9a-f]{6})/i.exec(typeof bg === "string" ? bg : "");
    if (!m) return "#fff";
    const n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62 ? "#2E2420" : "#fff";
  }
  function colorDe(ds, j, prop) { const c = ds[prop]; return Array.isArray(c) ? c[j % c.length] : c; }
  function sumar(arr) { return arr.reduce(function (s, v) { return s + (+v || 0); }, 0); }

  const pctLabelsPlugin = {
    id: "pctLabels",
    defaults: { modo: null },
    afterDatasetsDraw: function (chart, args, pluginOpts) {
      const ctx = chart.ctx, type = chart.config.type, opts = chart.options;
      const horizontal = opts.indexAxis === "y";
      const stacked = !!(opts.scales && opts.scales.x && opts.scales.x.stacked);
      // Gráficos de tendencia (líneas y barras por hora): la cantidad, no el %.
      const enValor = ((pluginOpts && pluginOpts.modo) || (type === "line" ? "valor" : "pct")) === "valor";
      const visibles = chart.data.datasets.map(function (d, i) { return i; }).filter(function (i) { return chart.isDatasetVisible(i); });
      const ocupados = [];
      ctx.save();
      ctx.font = "600 10.5px " + Chart.defaults.font.family;
      ctx.textBaseline = "middle";

      // Dibuja si cabe en el lienzo y no pisa otra etiqueta. align: left|center|right.
      function poner(texto, x, y, color, align) {
        const w = ctx.measureText(texto).width, h = 12;
        const x0 = align === "left" ? x : align === "right" ? x - w : x - w / 2;
        const r = { x0: x0 - 2, y0: y - h / 2 - 1, x1: x0 + w + 2, y1: y + h / 2 + 1 };
        if (r.x0 < 0 || r.y0 < 0 || r.x1 > chart.width || r.y1 > chart.height) return false;
        if (ocupados.some(function (o) { return r.x0 < o.x1 && r.x1 > o.x0 && r.y0 < o.y1 && r.y1 > o.y0; })) return false;
        ocupados.push(r);
        ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(texto, x, y);
        return true;
      }

      visibles.forEach(function (i) {
        const ds = chart.data.datasets[i], meta = chart.getDatasetMeta(i);
        const tipo = ds.type || type;  // gráficos mixtos: cada serie con su tipo
        meta.data.forEach(function (el, j) {
          const v = +ds.data[j];
          if (!v) return;

          if (tipo === "doughnut" || tipo === "pie") {
            const total = sumar(ds.data.filter(function (x, k) { return chart.getDataVisibility(k); }));
            const t = fmtPct(v, total); if (!t) return;
            const p = el.getProps(["startAngle", "endAngle", "innerRadius", "outerRadius"]);
            const pos = el.tooltipPosition();
            const largoArco = (p.endAngle - p.startAngle) * (p.innerRadius + p.outerRadius) / 2;
            if (largoArco < ctx.measureText(t).width + 6 || p.outerRadius - p.innerRadius < 14) return;
            poner(t, pos.x, pos.y, textoSobre(colorDe(ds, j, "backgroundColor")), "center");

          } else if (tipo === "bar" && stacked && (enValor || horizontal)) {
            // Una etiqueta por barra: el total, fuera de la barra, sobre la última serie con valor.
            // Barras horizontales: siempre así (pedido de Natalia, 2026-10-28: el valor por fuera);
            // el % de cada segmento queda en el tooltip (tooltipPctApilado).
            const arriba = visibles.filter(function (k) { return +chart.data.datasets[k].data[j]; }).pop();
            if (i !== arriba) return;
            const tot = sumar(visibles.map(function (k) { return chart.data.datasets[k].data[j]; })); if (!tot) return;
            const b = el.getProps(["x", "y"]);
            if (horizontal) poner(tot.toLocaleString("es-CO"), b.x + 5, b.y, "#4A3F38", "left");
            else poner(tot.toLocaleString("es-CO"), b.x, b.y - 8, "#4A3F38", "center");

          } else if (tipo === "bar" && stacked) {
            const total = sumar(visibles.map(function (k) { return chart.data.datasets[k].data[j]; }));
            const t = fmtPct(v, total); if (!t) return;
            const b = el.getProps(["x", "y", "base", "width", "height"]);
            const largo = horizontal ? Math.abs(b.x - b.base) : Math.abs(b.base - b.y);
            const grosor = horizontal ? b.height : b.width;
            if (largo < ctx.measureText(t).width + 6 || grosor < 12) return;
            const cx = horizontal ? (b.x + b.base) / 2 : b.x, cy = horizontal ? b.y : (b.y + b.base) / 2;
            poner(t, cx, cy, textoSobre(colorDe(ds, j, "backgroundColor")), "center");

          } else if (tipo === "bar") {
            const t = fmtPct(v, ds.pctTotal || sumar(ds.data)); if (!t) return;
            const texto = enValor ? v.toLocaleString("es-CO") + (ds.sufijo || "") : v.toLocaleString("es-CO") + " (" + t + ")";
            const b = el.getProps(["x", "y", "base"]);
            const dentro = textoSobre(colorDe(ds, j, "backgroundColor"));
            if (horizontal) poner(texto, b.x + 5, b.y, "#4A3F38", "left");  // siempre por fuera (margen en paddingPct)
            else { const tv = enValor ? texto : t; poner(tv, b.x, b.y - 8, "#4A3F38", "center") || poner(tv, b.x, b.y + 9, dentro, "center"); }

          } else if (tipo === "line") {
            // Tendencia: la cantidad. (Si se pidiera %, se omite "<1%" para no llenar el fondo.)
            const t = enValor ? v.toLocaleString("es-CO") + (ds.sufijo || "") : fmtPct(v, sumar(ds.data)); if (!t || t === "<1%") return;
            poner(t, el.x, el.y - 9, colorDe(ds, j, "borderColor") || "#4A3F38", "center");
          }
        });
      });
      ctx.restore();
    }
  };

  // Margen extra para que las etiquetas de % que van fuera de la barra/punto no se corten.
  function paddingPct(type, options) {
    const o = options || {}, stacked = !!(o.scales && o.scales.x && o.scales.x.stacked);
    const enValor = !!(o.plugins && o.plugins.pctLabels && o.plugins.pctLabels.modo === "valor");
    if (type === "bar" && o.indexAxis === "y") return { right: stacked ? 52 : 92 };
    if (type === "bar" && (!stacked || enValor)) return { top: 18 };
    if (type === "line") return { top: 16 };
    return null;
  }
  function renderChart(canvasId, type, data, options) {
    const el = document.getElementById(canvasId); if (!el) return null;
    if (chartRegistry[canvasId]) chartRegistry[canvasId].destroy();
    const ctx = el.getContext("2d"); el.classList.remove("chart-skeleton");
    options = options || {};
    const pad = paddingPct(type, options);
    if (pad && !(options.layout && options.layout.padding !== undefined)) options.layout = Object.assign({}, options.layout, { padding: pad });
    if (type === "bar" && options.indexAxis === "y" && options.scales && options.scales.x && options.scales.x.stacked) tooltipPctApilado(options);
    chartRegistry[canvasId] = new Chart(ctx, { type: type, data: data, options: options });
    return chartRegistry[canvasId];
  }
  // Barras apiladas horizontales: el total va por fuera y el % de cada segmento, en el tooltip.
  function tooltipPctApilado(options) {
    options.plugins = options.plugins || {};
    const tt = options.plugins.tooltip = options.plugins.tooltip || {};
    tt.callbacks = tt.callbacks || {};
    if (tt.callbacks.label) return;
    tt.callbacks.label = function (c) {
      const tot = sumar(c.chart.data.datasets.map(function (d, k) { return c.chart.isDatasetVisible(k) ? d.data[c.dataIndex] : 0; }));
      const v = +c.raw || 0;
      return c.dataset.label + ": " + v.toLocaleString("es-CO") + (tot ? " (" + (fmtPct(v, tot) || "0%") + ")" : "");
    };
  }
  function gridOpts() { return { color: "#EEEBE7", drawBorder: false }; }
  function horizontalBarOpts(extra) {
    return Object.assign({ indexAxis: "y", plugins: { legend: { display: false } },
      scales: { x: { grid: gridOpts(), beginAtZero: true, ticks: { precision: 0 } }, y: { grid: { display: false } } }, maintainAspectRatio: false }, extra || {});
  }
  function barOpts(extra) {
    return Object.assign({ plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false } }, y: { grid: gridOpts(), beginAtZero: true, ticks: { precision: 0 } } }, maintainAspectRatio: false }, extra || {});
  }
  function stackedBarOpts() {
    return { plugins: { legend: { position: "bottom", labels: { boxWidth: 11, boxHeight: 11, padding: 14 } } },
      scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, grid: gridOpts(), beginAtZero: true, ticks: { precision: 0 } } }, maintainAspectRatio: false };
  }
  function doughnutOpts() { return { cutout: "62%", plugins: { legend: { position: "bottom", labels: { boxWidth: 11, boxHeight: 11, padding: 14 } } }, maintainAspectRatio: false }; }
  function lineOpts(extra) {
    const base = { interaction: { mode: "index", intersect: false },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 11, boxHeight: 11, padding: 14 } },
        tooltip: { backgroundColor: "rgba(74,6,8,0.9)", titleColor: "#fff", bodyColor: "#e8e0d8", padding: 10, cornerRadius: 6 } },
      scales: { x: { grid: { display: false }, ticks: { maxRotation: 45, autoSkip: true } }, y: { grid: gridOpts(), beginAtZero: true, ticks: { precision: 0 } } },
      elements: { point: { radius: 2, hoverRadius: 5 }, line: { tension: 0.32 } }, maintainAspectRatio: false };
    if (extra) { if (extra.plugins) base.plugins = Object.assign({}, base.plugins, extra.plugins); Object.keys(extra).forEach(function (k) { if (k !== "plugins") base[k] = extra[k]; }); }
    return base;
  }

  function initDataTable(selector, options) {
    if (dtRegistry[selector]) { try { dtRegistry[selector].destroy(); } catch (e) {} }
    dtRegistry[selector] = $(selector).DataTable(Object.assign({ language: DT_LANG_ES }, options || {}));
    return dtRegistry[selector];
  }
  const DT_BUTTONS = [
    { extend: "excelHtml5", text: '<i class="bi bi-file-earmark-excel"></i> Excel', className: "dt-button" },
    { extend: "csvHtml5", text: '<i class="bi bi-filetype-csv"></i> CSV', className: "dt-button" }
  ];

  /* ========================= CARGA DE DATOS ========================= */

  // cache "no-cache": el navegador siempre pregunta al servidor, pero si el archivo
  // no cambió recibe un 304 y no vuelve a descargar los ~10 MB de casos.
  // 'generado_en' (lo pone el pipeline) indica si hay datos nuevos que dibujar.
  function loadCasos() {
    return fetch(CONFIG.casosSource, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        const gen = json && json.generado_en;
        if (!gen || gen !== STATE.genCasos) { STATE.rawCasos = (json && Array.isArray(json.casos)) ? json.casos : []; STATE.genCasos = gen; STATE.datosCambiaron = true; }
        STATE.errorCasos = null;
      })
      .catch(function (err) { STATE.errorCasos = "Origen no disponible (" + err.message + ")"; if (!STATE.rawCasos.length) STATE.rawCasos = []; });
  }
  function loadTareas() {
    return fetch(CONFIG.tareasSource, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        const gen = json && json.generado_en;
        if (!gen || gen !== STATE.genTareas) { STATE.rawTareas = (json && Array.isArray(json.tareas)) ? json.tareas : []; STATE.genTareas = gen; STATE.datosCambiaron = true; }
        STATE.errorTareas = null;
      })
      .catch(function (err) { STATE.errorTareas = "Origen no disponible (" + err.message + ")"; if (!STATE.rawTareas.length) STATE.rawTareas = []; });
  }
  // Metas (Notion): opcional. Si el archivo aún no existe, la sección muestra cómo activarla.
  function loadMetas() {
    return fetch(CONFIG.metasSource, { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        if (json && json.generado_en !== STATE.genMetas) { STATE.metas = json; STATE.genMetas = json.generado_en; STATE.datosCambiaron = true; }
      })
      .catch(function () { /* sin metas.json todavía */ });
  }
  // Journey (Notion): opcional, como metas.
  function loadJourney() {
    return fetch(CONFIG.journeySource + "?_=" + Date.now(), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        if (json && json.generado_en !== STATE.genJourney) { STATE.journey = json; STATE.genJourney = json.generado_en; STATE.datosCambiaron = true; }
      })
      .catch(function () { /* sin journey.json todavía */ });
  }
  function loadEventos() {
    return fetch(CONFIG.eventosSource + "?_=" + Date.now(), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        if (json && json.generado_en !== (STATE.eventos && STATE.eventos.generado_en)) { STATE.eventos = json; STATE.datosCambiaron = true; }
      })
      .catch(function () { /* sin eventos.json todavía: las modificaciones quedan en "—" */ });
  }
  // Perfil del estudiante: solo conteos por mes y tipo de servicio (ver renderPerfil). Opcional.
  function loadPerfil() {
    return fetch(CONFIG.perfilSource + "?_=" + Date.now(), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        if (json && json.generado_en !== (STATE.perfil && STATE.perfil.generado_en)) { STATE.perfil = json; STATE.datosCambiaron = true; }
      })
      .catch(function () { /* sin perfil.json todavía: la sección no se muestra */ });
  }
  // Nivel de estudio y periodicidad por caso (ver anotarPerfilCasos). Opcional: sin el archivo no hay filtros.
  function loadPerfilCasos() {
    return fetch(CONFIG.perfilCasosSource + "?_=" + Date.now(), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        const firma = json ? (json.generado_en || Object.keys(json.casos || {}).length) : null;
        if (json && firma !== STATE._perfilCasosFirma) { STATE.perfilCasos = json; STATE._perfilCasosFirma = firma; STATE.datosCambiaron = true; }
      })
      .catch(function () { /* sin perfil_casos.json: no se muestran los filtros de nivel y periodicidad */ });
  }
  function loadAllData(isManual) {
    setSyncStatus("syncing");
    STATE.datosCambiaron = false;
    return Promise.all([loadCasos(), loadTareas(), loadMetas(), loadEventos(), loadPerfil(), loadPerfilCasos(), loadEjecucion(), loadJourney(), loadRevision()]).then(function () {
      anotarPerfilCasos();
      STATE.lastUpdated = new Date();
      const hasError = !!(STATE.errorCasos || STATE.errorTareas);
      const allError = !!(STATE.errorCasos && STATE.errorTareas);
      setSyncStatus(allError ? "error" : (hasError ? "partial" : "ok"));
      renderErrorBanners();
      // Sin datos nuevos no hay nada que redibujar (evita congelar la página cada 5 min).
      if (STATE.firstLoadDone && !STATE.datosCambiaron) return;
      if (!STATE.firstLoadDone) { initEstadoFilterCasos(); initEstadoFilterTareas(); }
      populateCasosFilterBar(); populateTareasFilterBar(); populateExecFilterBar();
      renderAll();
      STATE.firstLoadDone = true;
    });
  }

  function initEstadoFilterCasos() {
    // Por defecto todos los estados, para que indicadores y gráficos cubran el
    // histórico completo; "Condición" permite quedarse solo con abiertos o cerrados.
    CASOS_FILTER.estado = [];
  }
  function initEstadoFilterTareas() {
    const set = new Set(); STATE.rawTareas.forEach(function (t) { if (t.estado) set.add(t.estado); });
    TAREAS_FILTER.estado = Array.from(set).sort(); // Tareas: por defecto se muestran todos los estados
  }

  /* ============================ UI: ESTADO / SYNC ============================ */

  function setSyncStatus(state) {
    const pill = document.getElementById("syncPill"); if (!pill) return;
    const icon = document.getElementById("syncIcon"), text = document.getElementById("syncText");
    pill.classList.remove("is-syncing", "is-error", "is-partial");
    if (state === "syncing") { pill.classList.add("is-syncing"); icon.className = "bi bi-arrow-repeat"; text.textContent = "Sincronizando…"; }
    else if (state === "ok") { icon.className = "bi bi-check-circle"; text.textContent = textoFechaDatos(); }
    else if (state === "partial") { pill.classList.add("is-partial"); icon.className = "bi bi-exclamation-circle"; text.textContent = "Sincronización parcial"; }
    else if (state === "error") { pill.classList.add("is-error"); icon.className = "bi bi-x-circle"; text.textContent = "Sin conexión a los orígenes"; }
    if (state !== "syncing") updateLastUpdatedUI();
  }
  /* "Datos a la fecha de …": la última vez que Natalia ejecutó el flujo a mano (data/ejecucion.json,
     lo escribe el workflow del pipeline solo en las ejecuciones manuales; pedido del 2026-10-30).
     Sin ese archivo no se muestra otra fecha: la de los casos también cambia con las automáticas. */
  function textoFechaDatos() {
    const iso = STATE.ejecucion && STATE.ejecucion.ultima_manual;
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return "Datos a la fecha: sin ejecución manual registrada";
    return "Datos a la fecha de " + d.toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" }) + ", " +
      d.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit" });
  }
  function loadEjecucion() {
    return fetch(CONFIG.ejecucionSource + "?_=" + Date.now(), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) { STATE.ejecucion = json; })
      .catch(function () { /* sin ejecucion.json todavía: se usa la fecha de los casos */ });
  }
  function updateLastUpdatedUI() {
    const el = document.getElementById("lastUpdateValue"); if (!el || !STATE.lastUpdated) return;
    const d = STATE.lastUpdated;
    el.textContent = String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0");
  }
  function renderErrorBanners() {
    const stack = document.getElementById("errorBannerStack"); if (!stack) return;
    let html = "";
    if (STATE.errorLibs) html += '<div class="error-banner"><i class="bi bi-exclamation-triangle-fill"></i> <strong>Librerías:</strong> ' + esc(STATE.errorLibs) + '</div>';
    if (STATE.errorRender && STATE.errorRender.length) html += '<div class="error-banner"><i class="bi bi-exclamation-triangle-fill"></i> <strong>Error al dibujar:</strong> ' + esc(STATE.errorRender.join(" · ")) + ' — el resto del tablero sí se actualizó.</div>';
    if (STATE.errorCasos) html += '<div class="error-banner"><i class="bi bi-exclamation-triangle-fill"></i> <strong>Casos:</strong> ' + esc(STATE.errorCasos) + ' — mostrando los últimos datos disponibles.</div>';
    if (STATE.errorTareas) html += '<div class="error-banner"><i class="bi bi-exclamation-triangle-fill"></i> <strong>Tareas:</strong> ' + esc(STATE.errorTareas) + ' — mostrando los últimos datos disponibles.</div>';
    html += bannerRevision();
    stack.innerHTML = html;
    renderEstadoRevision();
  }

  /* Revisión de los datos (pedido de Natalia, 2026-11-13): el pipeline revisa cada sincronización
     (fechas vaciadas, cambios masivos, archivos sin actualizar) y publica data/revision.json. Si la
     última sincronización trae algo raro, aparece un aviso arriba con el detalle de la semana. */
  function loadRevision() {
    return fetch(CONFIG.revisionSource + "?_=" + Date.now(), { cache: "no-cache" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) { STATE.revision = json; })
      .catch(function () { STATE.revision = null; });
  }
  function bannerRevision() {
    const rv = STATE.revision; if (!rv || rv.estado === "ok" || !rv.hallazgos) return "";
    const recientes = rv.hallazgos.filter(function (h) { return h.reciente; });
    if (!recientes.length) return "";
    const item = function (h) {
      return '<li><strong>' + esc(h.titulo) + '</strong>' + (h.sync ? ' · sincronización del ' + esc(h.sync) : '') + '<br>' + esc(h.detalle) +
        (h.casos && h.casos.length ? '<br><span class="rev-casos">Casos: ' + esc(h.casos.join(", ")) + (h.n > h.casos.length ? " y " + (h.n - h.casos.length) + " más" : "") + '</span>' : '') + '</li>';
    };
    const anteriores = rv.hallazgos.filter(function (h) { return !h.reciente; });
    return '<details class="rev-banner rev-banner--' + esc(rv.estado) + '"><summary><i class="bi bi-shield-exclamation"></i> <strong>Revisión de datos:</strong> ' +
      esc(recientes.map(function (h) { return h.titulo; }).join(" · ")) + ' <span class="rev-ver">ver detalle</span></summary>' +
      '<ul>' + recientes.map(item).join("") + '</ul>' +
      (anteriores.length ? '<p class="rev-sub">En los últimos ' + (rv.dias_revisados || 7) + ' días también:</p><ul>' + anteriores.map(item).join("") + '</ul>' : '') +
      '<p class="rev-sub">Las reglas de gestión ya ignoran fechas vaciadas, fechas que retroceden y cierres del sistema. Este aviso es para confirmar en Aranda que la exportación salió bien.</p></details>';
  }
  function renderEstadoRevision() {
    const el = document.getElementById("revisionEstado"); if (!el) return;
    const rv = STATE.revision;
    if (!rv) { el.innerHTML = ""; return; }
    const n = (rv.hallazgos || []).filter(function (h) { return h.reciente; }).length;
    el.className = "revision-estado revision-estado--" + rv.estado;
    el.innerHTML = rv.estado === "ok"
      ? '<i class="bi bi-shield-check"></i> Revisión de datos: sin problemas'
      : '<i class="bi bi-shield-exclamation"></i> Revisión de datos: ' + n + (rv.estado === "alerta" ? " alerta" : " aviso") + (n === 1 ? "" : "s");
    el.title = "Revisado el " + new Date(rv.generado_en).toLocaleString("es-CO") + (rv.ultima_sincronizacion ? " · última sincronización con cambios: " + rv.ultima_sincronizacion : "");
  }
  function showToast(message) {
    const stack = document.getElementById("toastStack"); if (!stack) return;
    const item = document.createElement("div"); item.className = "toast-item";
    item.innerHTML = '<i class="bi bi-exclamation-circle"></i> ' + esc(message);
    stack.appendChild(item);
    setTimeout(function () { item.classList.add("is-leaving"); setTimeout(function () { item.remove(); }, 400); }, 6000);
  }

  /* ============================ NAVEGACIÓN ============================ */

  function switchView(key) {
    document.querySelectorAll(".nav-link[data-view]").forEach(function (btn) { btn.classList.toggle("active", btn.getAttribute("data-view") === key); });
    document.querySelectorAll(".view[data-view]").forEach(function (sec) { sec.classList.toggle("active", sec.getAttribute("data-view") === key); });
    _vistaActual = key;
    updateViewTitle();
    renderVista(key);
    document.body.classList.remove("sidebar-is-open");
    const sidebar = document.getElementById("sidebar"), overlay = document.getElementById("sidebarOverlay");
    if (sidebar) sidebar.classList.remove("is-open"); if (overlay) overlay.classList.remove("is-open");
    setTimeout(function () { Object.keys(chartRegistry).forEach(function (id) { if (chartRegistry[id]) { try { chartRegistry[id].resize(); } catch (e) {} } }); }, 60);
  }

  // En Casos el título incluye la categoría activa ("Casos · Financiero").
  function updateViewTitle() {
    let title = VIEW_TITLES[_vistaActual] || _vistaActual;
    if (_vistaActual === "casos" && _casosActiveCat) title += " · " + _casosActiveCat;
    const titleEl = document.getElementById("viewTitle"), crumbEl = document.getElementById("breadcrumbCurrent");
    if (titleEl) titleEl.textContent = title; if (crumbEl) crumbEl.textContent = title;
  }

  // Enlace directo a una vista: #casos/Financiero, #gestion, #tareas…
  function abrirDesdeHash() {
    const partes = decodeURIComponent(location.hash.replace(/^#/, "")).split("/");
    if (!VIEW_TITLES[partes[0]]) return;
    switchView(partes[0]);
    if (partes[0] === "casos" && partes[1] && NIVEL1_CATS.indexOf(partes[1]) !== -1) setCasosCat(partes[1]);
  }

  function wireGestionTabs() {
    const tabsEl = document.getElementById("gestionTabs"); if (!tabsEl) return;
    tabsEl.querySelectorAll(".resp-tab-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const tab = this.getAttribute("data-tab");
        tabsEl.querySelectorAll(".resp-tab-btn").forEach(function (b) { b.classList.toggle("is-active", b === btn); });
        document.querySelectorAll(".gestion-sub").forEach(function (sv) { sv.classList.toggle("is-active", sv.id === "gestionSub-" + tab); });
        closeAllDropdowns();
        // Los gráficos dibujados con la sub-vista oculta quedan en 0×0: se reajustan al mostrarla.
        setTimeout(function () { Object.keys(chartRegistry).forEach(function (id) { try { chartRegistry[id].resize(); } catch (e) {} }); }, 60);
      });
    });
  }

  /* ============================ RENDERIZADO ============================ */

  // Qué dibuja cada vista. Solo se dibuja la vista visible; las demás quedan
  // pendientes y se dibujan al entrar (switchView). Así un cambio de filtro no
  // redibuja tablas y gráficos ocultos, y los gráficos nunca se crean en 0×0.
  const VIEW_RENDERERS = {
    resumen: [["Resumen ejecutivo", renderExecutive]],
    casos: [["Casos", renderCasosView]],
    tareas: [["Tareas", renderTareasView]],
    metas: [["Metas y progreso", renderMetas]],
    journey: [["Journey estudiantes", renderJourney]],
    gestion: [["Atención Prioritaria", renderAttention], ["Responsables", renderResponsables], ["Grupos", renderGrupos], ["Fuera del reporte", renderFueraReporte]]
  };
  let _vistasPendientes = {};

  function renderAll() {
    applyCasosFilter(); applyTareasFilter();
    STATE.statsCasos = computeCasosStats(STATE.casos);
    STATE.statsTareas = computeTareasStats(STATE.tareas);
    updateLastUpdatedUI();
    updateSidebarBadges();
    renderNavCasosSub();
    STATE.errorRender = [];
    Object.keys(VIEW_RENDERERS).forEach(function (k) { _vistasPendientes[k] = true; });
    renderVista(_vistaActual);
  }

  function renderVista(key) {
    if (!_vistasPendientes[key]) return;
    delete _vistasPendientes[key];
    // Cada sección en su propio try/catch: si una falla (p.ej. falta Chart.js o
    // DataTables), las demás igual se dibujan.
    (VIEW_RENDERERS[key] || []).forEach(function (sec) {
      try { sec[1](); } catch (e) { console.error("[render] " + sec[0] + ":", e); STATE.errorRender.push(sec[0] + " (" + e.message + ")"); }
    });
    renderErrorBanners();
  }

  function updateSidebarBadges() {
    const navAtencion = document.getElementById("navBadgeAtencion");
    // Mismo criterio que la pestaña Atención prioritaria (vencidos, vencidos por fecha y críticos).
    if (navAtencion) navAtencion.textContent = casosEnAtencion().length;
    const navCasos = document.getElementById("navBadgeCasos");
    if (navCasos) navCasos.textContent = STATE.statsCasos.abiertos;
    const navMetas = document.getElementById("navBadgeMetas");
    if (navMetas) {
      const venc = STATE.metas ? STATE.metas.tareas.filter(function (t) { return situacionTarea(t) === "vencida"; }).length : 0;
      navMetas.textContent = venc; navMetas.style.display = venc ? "" : "none";
    }
    const navJourney = document.getElementById("navBadgeJourney");
    if (navJourney) {
      const vj = STATE.journey ? STATE.journey.actividades.filter(function (a) { return situacionJourney(a) === "vencida"; }).length : 0;
      navJourney.textContent = vj; navJourney.style.display = vj ? "" : "none";
    }
    const navTareas = document.getElementById("navBadgeTareas");
    if (navTareas) navTareas.textContent = STATE.statsTareas.pendientes;
  }

  /* ---------------------- RESUMEN EJECUTIVO ---------------------- */

  function populateExecFilterBar() {
    const bar = document.getElementById("execFilterBar"); if (!bar) return;
    function uniqueVals(field) { return Array.from(new Set(STATE.rawCasos.map(function (r) { return r[field] || ""; }).filter(Boolean))).sort(); }
    const nivel2Opts = Array.from(new Set(STATE.rawCasos.filter(function (r) {
      return !EXEC_FILTER.nivel1.length || EXEC_FILTER.nivel1.indexOf(nivel1Effective(r)) !== -1;
    }).map(cat1))).sort();
    const dropsHtml =
      buildMsDropHTML("nivel1", "Tipo de servicio", "bi-collection", catsPresentes(), EXEC_FILTER) +
      buildMsDropHTML("nivel2", "Categoría 1", "bi-diagram-2", nivel2Opts, EXEC_FILTER) +
      buildMsDropHTML("clasificacion", "Clasificación", "bi-exclamation-triangle", CLASIFICACIONES, EXEC_FILTER) +
      buildMsDropHTML("autor", "Autor", "bi-person-plus", AUTORES_GESTORES, EXEC_FILTER) +
      buildMsDropHTML("grupo", "Grupo", "bi-building", uniqueVals("grupo_responsable"), EXEC_FILTER) +
      buildMsDropHTML("responsable", "Responsable", "bi-person", uniqueVals("responsable"), EXEC_FILTER) +
      buildMsDropHTML("estado", "Estado", "bi-circle-half", uniqueVals("estado"), EXEC_FILTER) +
      buildMsDropHTML("condicion", "Condición", "bi-toggle2-on", CONDICIONES, EXEC_FILTER) +
      buildMsDropHTML("tipoRegistro", "Canal de registro", "bi-tag", uniqueVals("tipo_registro"), EXEC_FILTER) +
      buildMsDropHTML("fuente", "Origen", "bi-database", uniqueVals("fuente"), EXEC_FILTER) + dropsPerfil(EXEC_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="execFilterDrops">' + dropsHtml + '</div>' +
      '<div class="gfb-dates"><div class="filter-group"><label for="execFechaDesde">Desde</label>' +
      '<input type="date" id="execFechaDesde" class="filter-select filter-select--sm"' + (EXEC_FILTER.fechaDesde ? ' value="' + EXEC_FILTER.fechaDesde + '"' : '') + '></div>' +
      '<div class="filter-group"><label for="execFechaHasta">Hasta</label>' +
      '<input type="date" id="execFechaHasta" class="filter-select filter-select--sm"' + (EXEC_FILTER.fechaHasta ? ' value="' + EXEC_FILTER.fechaHasta + '"' : '') + '></div></div>' +
      '<button class="gfb-clear" id="execFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    let nivel1Previo = EXEC_FILTER.nivel1.join("|");
    wireFilterBar("execFilterBar", "execFilterDrops", EXEC_FILTER, function () {
      // Si cambió la categoría, las subcategorías disponibles cambian: se rearma la barra.
      if (EXEC_FILTER.nivel1.join("|") !== nivel1Previo) { EXEC_FILTER.nivel2 = []; populateExecFilterBar(); }
      renderAll();
    }, ["execFechaDesde", "execFechaHasta"]);
    const clearBtn = document.getElementById("execFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      Object.keys(EXEC_FILTER).forEach(function (k) { EXEC_FILTER[k] = Array.isArray(EXEC_FILTER[k]) ? [] : ""; });
      populateExecFilterBar(); renderAll();
    });
  }

  function renderExecutive() {
    STATE.execCasos = filtrarCasosExec(); STATE.execTareas = filtrarTareasExec();
    STATE.statsExec = computeCasosStats(STATE.execCasos);
    STATE.statsExecTareas = computeTareasStats(STATE.execTareas);
    const s = STATE.statsExec, st = STATE.statsExecTareas;
    const grid = document.getElementById("kpiExecGrid");
    if (grid) {
      grid.innerHTML =
        kpi("Total de casos", s.total, "info", "bi-collection", s.abiertos + " abiertos · " + s.cerrados + " cerrados" + (s.fueraReporte ? " · " + s.fueraReporte + " fuera del reporte" : "")) +
        kpiClientes(STATE.execCasos) +
        kpi("Cumplimiento ANS", pctCumplimiento(s.ansReal) + "%", "sla", "bi-stopwatch", s.ansReal["Cumplido"] + " cumplidos · Condición real de ANS") +
        kpi("Vencidos", s.vencidos, "vencido", "bi-x-octagon", "abiertos · " + pct(s.vencidos, s.abiertos) + "% de los abiertos") +
        kpi("Vencidos cerrados", s.vencidosCerrados, "vencido", "bi-archive", pct(s.vencidosCerrados, s.cerrados) + "% de los cerrados") +
        kpi("Críticos", s.criticos, "critico", "bi-exclamation-triangle", "abiertos · " + pct(s.criticos, s.abiertos) + "% de los abiertos") +
        kpi("En riesgo", s.riesgo, "riesgo", "bi-shield-exclamation", "abiertos · " + pct(s.riesgo, s.abiertos) + "% de los abiertos") +
        kpi("Tiempo promedio", fmtDuracion(s.avgTiempo), "normal", "bi-clock-history", "transcurrido por caso") +
        kpi("Tareas totales", st.total, "info", "bi-list-task", st.completadas + " completadas · " + st.pendientes + " pendientes") +
        kpi("Tareas pendientes", st.pendientes, "info", "bi-list-check", pct(st.pendientes, st.total) + "% del total");
    }
    renderExecCharts();
    renderComparativoNivel1();
  }

  function renderExecCharts() {
    const periodContainer = document.getElementById("execTendPeriod");
    if (periodContainer) { periodContainer.innerHTML = buildPeriodBtnsHTML(true); wireTendencyBtns(periodContainer); }
    const execTitle = document.getElementById("execTendTitle");

    if (TENDENCY_PERIOD === "hora") {
      // Por horas solo casos: las tareas no traen hora de creación.
      const hb = getTendenciaCounts(STATE.execCasos, "hora", "fecha_registro", EXEC_FILTER);
      const pico = horaPico(hb);
      if (execTitle) execTitle.textContent = "Casos por hora de registro" + (pico ? " · pico " + pico.label + " (" + pico.count.toLocaleString("es-CO") + ")" : "");
      ajustarScrollTendencia("execTendInner", hb.length);
      renderChart("chartExecTendencia", "bar", { labels: hb.map(function (b) { return b.label; }),
        datasets: [{ label: "Casos creados (las tareas no traen hora)", data: hb.map(function (b) { return b.count; }), backgroundColor: "#8C0F13", borderRadius: 3 }] }, horasOpts(false));
      renderChart("chartExecClasificacion", "doughnut", toChartDataDoughnut(STATE.statsExec.ansReal, null, ANS_REAL_COLORS), doughnutOpts());
      return;
    }
    if (execTitle) execTitle.textContent = "Tendencia de creación: Casos y Tareas";

    // Casos y Tareas sobre el mismo periodo (el rango de fechas de los filtros del
    // resumen, o el rango por defecto), para que ambas series compartan etiquetas.
    const minC = fechaMinima(STATE.execCasos, "fecha_registro"), minT = fechaMinima(STATE.execTareas, "fecha_creacion");
    const desdeMin = [minC, minT].filter(Boolean).sort()[0];
    const casosBuckets = getTendenciaCounts(STATE.execCasos, TENDENCY_PERIOD, "fecha_registro", EXEC_FILTER, desdeMin);
    const tareasBuckets = getTendenciaCounts(STATE.execTareas, TENDENCY_PERIOD, "fecha_creacion", EXEC_FILTER, desdeMin);
    // Días/semanas/meses: mismo rango, así que los buckets coinciden uno a uno.
    // Años: cada serie trae sus propios años y se alinean por etiqueta.
    let labels = casosBuckets.map(function (b) { return b.label; });
    let serie = function (buckets) { return buckets.map(function (b) { return b.count; }); };
    if (TENDENCY_PERIOD === "año") {
      labels = Array.from(new Set(labels.concat(tareasBuckets.map(function (b) { return b.label; })))).sort();
      serie = function (buckets) { const m = {}; buckets.forEach(function (b) { m[b.label] = b.count; }); return labels.map(function (l) { return m[l] || 0; }); };
    }
    ajustarScrollTendencia("execTendInner", labels.length);
    renderChart("chartExecTendencia", "line", { labels: labels, datasets: [
      { label: "Casos creados", data: serie(casosBuckets), borderColor: "#8C0F13", backgroundColor: "#8C0F1322", fill: true },
      { label: "Tareas creadas", data: serie(tareasBuckets), borderColor: "#4A6B8C", backgroundColor: "#4A6B8C22", fill: true }
    ] }, lineOptsAncho("execTendInner"));

    renderChart("chartExecClasificacion", "doughnut", toChartDataDoughnut(STATE.statsExec.ansReal, null, ANS_REAL_COLORS), doughnutOpts());
  }

  function renderComparativoNivel1() {
    const cats = catsPresentes();
    const s = STATE.statsExec;
    // Destruir la tabla ANTES de reescribir las filas: si se destruye después,
    // DataTables restaura las filas anteriores y la tabla no reflejaba los filtros.
    const selComp = "#tableComparativo";
    if (dtRegistry[selComp]) { try { dtRegistry[selComp].destroy(); } catch (e) {} delete dtRegistry[selComp]; }
    const tbody = document.querySelector(selComp + " tbody");
    if (tbody) {
      let html = "";
      cats.forEach(function (c) {
        const d = s.porNivel1[c] || { total: 0, vencidos: 0, criticos: 0, riesgo: 0, abiertos: 0, vencidosCerrados: 0, ansReal: contadorAnsReal() };
        const aTiempo = pctCumplimiento(d.ansReal);
        html += '<tr>' +
          '<td>' + nivel1ChipHTML(c) + '</td>' +
          '<td data-order="' + d.total + '">' + d.total.toLocaleString("es-CO") + '</td>' +
          '<td data-order="' + d.abiertos + '">' + d.abiertos + '</td>' +
          '<td data-order="' + aTiempo + '">' + (d.total ? aTiempo + '%' : '—') + '</td>' +
          '<td data-order="' + d.vencidos + '">' + d.vencidos + '</td>' +
          '<td data-order="' + d.criticos + '">' + d.criticos + '</td>' +
          '<td data-order="' + d.riesgo + '">' + d.riesgo + '</td>' +
          '<td data-order="' + d.vencidosCerrados + '">' + d.vencidosCerrados + '</td>' +
          '</tr>';
      });
      tbody.innerHTML = html;
    }
    initDataTable("#tableComparativo", { paging: false, searching: false, info: false, order: [] });

    renderAnsPorCategoria("chartComparativoStack", s, cats);
    renderCategoriasChart("chartExecCategorias", STATE.execCasos);
    renderNivelAtencionChart("chartExecNivelAtencion", STATE.execCasos);
    renderPerfil("exec", EXEC_FILTER.nivel1, EXEC_FILTER.fechaDesde, EXEC_FILTER.fechaHasta, STATE.execCasos);
  }

  // Barras apiladas: Condición real de ANS por categoría.
  // Casos por categoría (Categoría 2 del catálogo; ver categoriaCaso): top 15, con el %
  // sobre todos los casos (pctTotal) y la altura según la cantidad de barras.
  function renderCategoriasChart(canvasId, records) {
    const conteo = {};
    records.forEach(function (r) { const c = categoriaCaso(r); conteo[c] = (conteo[c] || 0) + 1; });
    const datos = toChartDataBar(conteo, "#4A0608", 15);
    const cv = document.getElementById(canvasId);
    if (cv && cv.parentElement) cv.parentElement.style.height = Math.max(240, datos.labels.length * 28 + 60) + "px";
    renderChart(canvasId, "bar", datos, horizontalBarOpts());
  }
  // Barras apiladas por nivel de atención: Condición real de ANS; la etiqueta trae el total y su %.
  function renderNivelAtencionChart(canvasId, records) {
    const cnt = {};
    NIVELES_ATENCION.forEach(function (n) { cnt[n] = contadorAnsReal(); });
    records.forEach(function (r) { cnt[nivelAtencion(r)][ansReal(r)]++; });
    const tot = function (n) { return sumar(ANS_REAL.map(function (k) { return cnt[n][k]; })); };
    const total = records.length;
    const labels = NIVELES_ATENCION.map(function (n) { return n + ": " + tot(n).toLocaleString("es-CO") + " (" + (fmtPct(tot(n), total) || "0%") + ")"; });
    renderChart(canvasId, "bar", { labels: labels, datasets: datasetsAnsReal(labels, function (l, i) { return cnt[NIVELES_ATENCION[i]]; }) },
      Object.assign(stackedBarOpts(), { indexAxis: "y", scales: { x: { stacked: true, beginAtZero: true, grid: gridOpts(), ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } } }));
  }
  /* Perfil del estudiante (pedido de Natalia, 2026-10-28; opción A de privacidad): nivel de
     estudio, periodicidad, beneficio DigiCampus/Comfandi, convocatoria y plan de estudio.
     - Todos (porCaso) se cuentan sobre los casos de la vista (perfil_casos.json), así que responden
       a TODOS los filtros. Si el archivo por caso no trae un campo, ese gráfico usa los conteos de
       data/perfil.json (solo tipo de servicio y fechas, por mes). */
  const PERFIL_GRAFICOS = [
    { campo: "nivel", porCaso: "nivel_estudio", titulo: "Nivel de estudio", explica: "casos por nivel de estudio del estudiante · responde a todos los filtros · % sobre los casos con dato", icono: "bi-mortarboard", tipo: "doughnut" },
    { campo: "periodicidad", porCaso: "periodicidad", titulo: "Periodicidad", explica: "casos por periodicidad del programa del estudiante · responde a todos los filtros · % sobre los casos con dato", icono: "bi-calendar3", tipo: "doughnut" },
    { campo: "beneficio", porCaso: "beneficio", titulo: "Beneficiarios DigiCampus y Comfandi", explica: "casos de estudiantes con beneficio, por porcentaje DigiCampus o Comfandi · responde a todos los filtros · % sobre todos los casos con dato", icono: "bi-award", tipo: "bar", quitar: ["Sin beneficio"] },
    { campo: "convocatoria", porCaso: "convocatoria", titulo: "Convocatoria DigiCampus", explica: "casos de beneficiarios DigiCampus por versión de la convocatoria · responde a todos los filtros · % sobre todos los casos con dato", icono: "bi-megaphone", tipo: "bar", quitar: ["No aplica"] },
    { campo: "plan", porCaso: "plan_estudio", titulo: "Plan de estudio", explica: "casos por plan de estudio del estudiante, los 15 con más casos · responde a todos los filtros · % sobre los casos con dato", icono: "bi-journal-text", tipo: "bar", top: 15, ancho: true }
  ];
  function renderPerfil(prefijo, nivel1s, desde, hasta, registros) {
    const cont = document.getElementById(prefijo + "Perfil"); if (!cont) return;
    const P = STATE.perfil;
    if (!P || !P.filas) { cont.innerHTML = ""; return; }
    const mDesde = (desde || "").slice(0, 7), mHasta = (hasta || "").slice(0, 7);
    const conteo = {}; let total = 0, conDato = 0;
    P.filas.forEach(function (f) {
      const mes = f[0], n1 = f[1], campo = f[2], valor = f[3], n = f[4];
      if (nivel1s && nivel1s.length && nivel1s.indexOf(n1) === -1) return;
      if (mDesde && mes < mDesde) return;
      if (mHasta && mes > mHasta) return;
      (conteo[campo] = conteo[campo] || {})[valor] = ((conteo[campo] || {})[valor] || 0) + n;
      if (campo === "nivel") { total += n; if (valor !== "Sin dato") conDato += n; }
    });
    if (!cont.dataset.armado) {
      cont.innerHTML = '<div class="panel" style="margin-bottom:18px"><div class="panel-header"><h2><i class="bi bi-person-vcard"></i> Perfil del estudiante</h2>' +
        '<span class="panel-sub" id="' + prefijo + 'PerfilNota"></span></div><div class="grid-2col" style="margin-bottom:0">' +
        PERFIL_GRAFICOS.map(function (g, i) {
          return '<div' + (g.ancho ? ' style="grid-column:1 / -1"' : '') + '><h3 class="perfil-sub"><i class="bi ' + g.icono + '"></i> ' + esc(g.titulo) + ' <span class="perfil-explica">(' + esc(g.explica) + ')</span></h3>' +
            '<div class="chart-wrap" id="' + prefijo + 'PerfilWrap' + i + '"><canvas id="' + prefijo + 'Perfil' + i + '" class="chart-skeleton"></canvas></div></div>';
        }).join("") + '</div></div>';
      cont.dataset.armado = "1";
    }
    // Nivel y periodicidad desde los casos de la vista (todos los filtros), si hay datos por caso.
    const porCaso = !!(STATE.perfilCasos && registros);
    let vista = 0, vistaConDato = 0;
    if (porCaso) PERFIL_GRAFICOS.forEach(function (g) {
      if (!g.porCaso || !perfilCasoTiene(g.campo)) return;
      const cc = conteo[g.campo] = {};
      registros.forEach(function (r) { const v = r[g.porCaso] || SIN_DATO_PERFIL; cc[v] = (cc[v] || 0) + 1; });
    });
    if (porCaso) { vista = registros.length; vistaConDato = registros.filter(function (r) { return r.nivel_estudio && r.nivel_estudio !== SIN_DATO_PERFIL; }).length; }
    const nota = document.getElementById(prefijo + "PerfilNota");
    if (nota) nota.textContent = porCaso
      ? vistaConDato.toLocaleString("es-CO") + " de " + vista.toLocaleString("es-CO") + " casos de la vista con datos del estudiante (" + (fmtPct(vistaConDato, vista) || "0%") +
        ") · todos los gráficos responden a los filtros · % sobre los casos con datos"
      : conDato.toLocaleString("es-CO") + " de " + total.toLocaleString("es-CO") + " casos con datos del estudiante (" + (fmtPct(conDato, total) || "0%") +
        ") · solo responde al tipo de servicio y a las fechas (por mes): por privacidad no se publica el dato por caso · % sobre los casos con datos";
    PERFIL_GRAFICOS.forEach(function (g, i) {
      const c = {}; Object.keys(conteo[g.campo] || {}).forEach(function (v) { if (v !== "Sin dato" && v !== "Protegido" && (g.quitar || []).indexOf(v) === -1) c[v] = conteo[g.campo][v]; });
      const id = prefijo + "Perfil" + i, wrap = document.getElementById(prefijo + "PerfilWrap" + i);
      if (g.tipo === "doughnut") { if (wrap) wrap.style.height = "240px"; renderChart(id, "doughnut", toChartDataDoughnut(c, null, null), doughnutOpts()); return; }
      const datos = toChartDataBar(c, "#8C0F13", g.top || 10);
      // % sobre los casos con datos del estudiante (de la vista si el gráfico es por caso).
      datos.datasets[0].pctTotal = porCaso && g.porCaso && perfilCasoTiene(g.campo) ? vistaConDato : conDato;
      if (wrap) wrap.style.height = Math.max(160, datos.labels.length * 28 + 50) + "px";
      renderChart(id, "bar", datos, horizontalBarOpts());
    });
  }
  function renderAnsPorCategoria(canvasId, stats, cats) {
    renderChart(canvasId, "bar", { labels: cats, datasets: datasetsAnsReal(cats, function (c) { const d = stats.porNivel1[c]; return d ? d.ansReal : null; }) }, stackedBarOpts());
  }
  // Un dataset por resultado de la Condición real de ANS; cntDe(etiqueta) da su contador.
  function datasetsAnsReal(labels, cntDe) {
    return ANS_REAL.map(function (res) {
      return { label: res, backgroundColor: ANS_REAL_COLORS[res], data: labels.map(function (l, i) { const c = cntDe(l, i); return c ? c[res] : 0; }) };
    });
  }

  /* ---------------------- ATENCIÓN PRIORITARIA ---------------------- */

  // Atención Prioritaria mira todos los casos (no depende de los filtros de Casos)
  // y tiene su propia barra de filtros sobre los casos abiertos vencidos o críticos.
  // Atención prioritaria (opción B, pedido de Natalia 2026-10-07): casos abiertos
  //   - Vencido / Crítico según el Progreso, o
  //   - "Vencido por fecha": Condición real = Vencido sin atender (la fecha estimada ya
  //     pasó sin atención real) aunque el Progreso no avance (p. ej. En Espera).
  const MOTIVOS_ATENCION = ["Vencido", "Crítico", "Vencido por fecha"];
  function motivoAtencion(r) {
    if (!esAbierto(r)) return null;
    const cls = effectiveClass(r);
    if (cls === "Vencido") return "Vencido";
    if (cls === "Critico") return "Crítico";
    return ansReal(r) === "Vencido sin atender" ? "Vencido por fecha" : null;
  }
  // Clasificación única de un caso abierto para todos los indicadores de vencidos (Resumen, Casos,
  // Atención, Grupos, Responsables y evaluación): Vencido = por Progreso O por fecha (Vencido sin
  // atender), Crítico y En riesgo por Progreso. Cerrados y fuera del reporte -> "Normal".
  function clasifAbierto(r) {
    const m = motivoAtencion(r);
    if (m === "Vencido" || m === "Vencido por fecha") return "Vencido";
    if (m === "Crítico") return "Critico";
    return esAbierto(r) && effectiveClass(r) === "Riesgo" ? "Riesgo" : "Normal";
  }
  function casosEnAtencion() {
    return STATE.rawCasos.filter(function (r) { return motivoAtencion(r) !== null; });
  }
  function populateAtencionFilterBar() {
    const bar = document.getElementById("atencionFilterBar"); if (!bar) return;
    const base = casosEnAtencion();
    const enCat = base.filter(function (r) { return !ATENCION_FILTER.nivel1.length || ATENCION_FILTER.nivel1.indexOf(nivel1Effective(r)) !== -1; });
    function uniqueVals(records, field) { return Array.from(new Set(records.map(function (r) { return r[field] || ""; }).filter(function (v) { return v && v !== "N/A"; }))).sort(); }
    const dropsHtml =
      buildMsDropHTML("clasificacion", "Motivo", "bi-exclamation-triangle", MOTIVOS_ATENCION, ATENCION_FILTER) +
      buildMsDropHTML("nivel1", "Tipo de servicio", "bi-collection", catsPresentes().filter(function (c) { return base.some(function (r) { return nivel1Effective(r) === c; }); }), ATENCION_FILTER) +
      buildMsDropHTML("nivel2", "Categoría 1", "bi-diagram-2", Array.from(new Set(enCat.map(cat1))).sort(), ATENCION_FILTER) +
      buildMsDropHTML("grupo", "Grupo", "bi-building", uniqueVals(base, "grupo_responsable"), ATENCION_FILTER) +
      buildMsDropHTML("responsable", "Responsable", "bi-person", uniqueVals(base, "responsable"), ATENCION_FILTER) +
      buildMsDropHTML("estado", "Estado", "bi-circle-half", uniqueVals(base, "estado"), ATENCION_FILTER) + dropsPerfil(ATENCION_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="atencionFilterDrops">' + dropsHtml + '</div>' +
      '<div class="gfb-dates"><div class="filter-group"><label for="atencionFechaDesde">Desde</label>' +
      '<input type="date" id="atencionFechaDesde" class="filter-select filter-select--sm"' + (ATENCION_FILTER.fechaDesde ? ' value="' + ATENCION_FILTER.fechaDesde + '"' : '') + '></div>' +
      '<div class="filter-group"><label for="atencionFechaHasta">Hasta</label>' +
      '<input type="date" id="atencionFechaHasta" class="filter-select filter-select--sm"' + (ATENCION_FILTER.fechaHasta ? ' value="' + ATENCION_FILTER.fechaHasta + '"' : '') + '></div></div>' +
      '<button class="gfb-clear" id="atencionFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    const nivel1Previo = ATENCION_FILTER.nivel1.join("|");
    wireFilterBar("atencionFilterBar", "atencionFilterDrops", ATENCION_FILTER, function () {
      // Si cambió la categoría, las subcategorías disponibles cambian: se rearma la barra.
      if (ATENCION_FILTER.nivel1.join("|") !== nivel1Previo) { ATENCION_FILTER.nivel2 = []; populateAtencionFilterBar(); }
      renderAttentionContent();
    }, ["atencionFechaDesde", "atencionFechaHasta"]);
    const clearBtn = document.getElementById("atencionFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      Object.keys(ATENCION_FILTER).forEach(function (k) { ATENCION_FILTER[k] = Array.isArray(ATENCION_FILTER[k]) ? [] : ""; });
      populateAtencionFilterBar(); renderAttentionContent();
    });
  }
  /* ---------------------- FUERA DEL REPORTE ---------------------- */
  // Casos que dejaron de venir en el export (ver esFueraReporte): listado completo, sin
  // filtros de otras vistas, con su último estado conocido. Más recientes primero.
  function renderFueraReporte() {
    const casos = STATE.rawCasos.filter(esFueraReporte)
      .sort(function (a, b) { return (b.fuera_export_desde || "").localeCompare(a.fuera_export_desde || ""); });
    const badge = document.getElementById("badgeFueraReporte");
    if (badge) { badge.textContent = casos.length; badge.style.display = casos.length ? "" : "none"; }
    const resumen = document.getElementById("fueraReporteResumen");
    if (resumen) {
      const grupos = countBy(casos, "grupo_responsable");
      const top = sortedEntries(grupos, 3).map(function (e) { return e[0] + " (" + e[1] + ")"; }).join(" · ");
      resumen.textContent = casos.length + (casos.length === 1 ? " caso" : " casos") + (top ? " · últimos grupos: " + top : "");
    }
    const sel = "#tableFueraReporte";
    const txt = function (d) { return esc(d); };
    if (dtRegistry[sel]) { try { dtRegistry[sel].destroy(); } catch (e) {} delete dtRegistry[sel]; }
    dtRegistry[sel] = $(sel).DataTable({
      language: DT_LANG_ES, data: casos, deferRender: true,
      columns: [
        { data: "caso", render: txt }, { data: "fecha_registro", render: txt },
        { data: "estado", render: txt }, { data: "fuera_export_desde", render: txt },
        { data: "grupo_responsable", render: txt }, { data: "responsable", render: txt }, { data: "autor", render: txt },
        { data: null, render: function (d, type, r) { const n1 = nivel1Effective(r); return type === "display" ? nivel1ChipHTML(n1) : n1; } },
        { data: null, render: function (d, type, r) { return esc(categoriaCaso(r)); } },
        { data: null, render: function (d, type, r) { const c = ansReal(r); return type === "display" ? ansRealPillHTML(c) : c; } },
        { data: null, render: function (d, type, r) { return fechaHoraTxt(r.fecha_estimada_solucion_dt || r.fecha_estimada_solucion, type); } },
        { data: null, render: function (d, type, r) { return fechaHoraTxt(r.fecha_atencion_real_dt || r.fecha_atencion_real, type); } },
        { data: "fecha_modificacion", render: txt }
      ],
      columnDefs: [{ targets: "_all", defaultContent: "" }],
      paging: true, pageLength: 15, order: [], dom: "frtipB", buttons: DT_BUTTONS
    });
  }

  function renderAttention() { populateAtencionFilterBar(); renderAttentionContent(); }

  function renderAttentionContent() {
    const f = ATENCION_FILTER;
    const filtrados = casosEnAtencion().filter(function (r) {
      const n1 = nivel1Effective(r);
      if (f.clasificacion.length && f.clasificacion.indexOf(motivoAtencion(r)) === -1) return false;
      if (f.nivel1.length && f.nivel1.indexOf(n1) === -1) return false;
      if (f.nivel2.length && f.nivel2.indexOf(cat1(r)) === -1) return false;
      if (f.grupo.length && f.grupo.indexOf(r.grupo_responsable) === -1) return false;
      if (f.responsable.length && f.responsable.indexOf(r.responsable) === -1) return false;
      if (f.estado.length && f.estado.indexOf(r.estado) === -1) return false;
      if (!pasaPerfilCaso(f, r)) return false;
      if (f.fechaDesde && (r.fecha_registro || "") < f.fechaDesde) return false;
      if (f.fechaHasta && (r.fecha_registro || "") > f.fechaHasta) return false;
      return true;
    });
    const porMotivo = { "Vencido": 0, "Crítico": 0, "Vencido por fecha": 0 };
    const vencPorResp = {}, vencPorCat = {}, vencPorN1 = {};
    filtrados.forEach(function (r) {
      const m = motivoAtencion(r); porMotivo[m]++;
      if (m === "Crítico") return;  // los destacados cuentan vencidos (por progreso o por fecha)
      const suma = function (o, k) { o[k] = (o[k] || 0) + 1; };
      suma(vencPorResp, r.responsable || "Sin asignar"); suma(vencPorCat, categoriaCaso(r)); suma(vencPorN1, nivel1Effective(r));
    });
    const grid = document.getElementById("kpiAttentionGrid");
    if (grid) {
      grid.innerHTML =
        kpi("Vencidos", porMotivo["Vencido"], "vencido", "bi-x-octagon", "por Progreso · requieren acción inmediata") +
        kpi("Vencidos por fecha", porMotivo["Vencido por fecha"], "vencido", "bi-calendar-x", "pasó la fecha estimada sin atención (p. ej. En Espera)") +
        kpi("Críticos", porMotivo["Crítico"], "critico", "bi-exclamation-triangle", "por vencer en horas") +
        kpi("Total en atención", filtrados.length, "atencion", "bi-megaphone", "vencidos + vencidos por fecha + críticos");
    }
    setSpotlight("spotlightResponsable", topEntry(vencPorResp)); setSpotlight("spotlightCategoria", topEntry(vencPorCat)); setSpotlight("spotlightArea", topEntry(vencPorN1));

    // Orden: vencidos, vencidos por fecha, críticos; dentro de cada uno, mayor progreso primero.
    const atencionCases = filtrados.slice().sort(function (a, b) {
      return (MOTIVOS_ATENCION.indexOf(motivoAtencion(a)) - MOTIVOS_ATENCION.indexOf(motivoAtencion(b))) ||
        (effectiveProgreso(b) - effectiveProgreso(a));
    });

    const selAt = "#tableAtencion";
    if (dtRegistry[selAt]) { try { dtRegistry[selAt].destroy(); } catch (e) {} delete dtRegistry[selAt]; }
    const tbodyAt = document.querySelector(selAt + " tbody");
    if (tbodyAt) tbodyAt.innerHTML = atencionCases.map(function (r) { return buildCaseRow(r, true); }).join("");
    dtRegistry[selAt] = $(selAt).DataTable(Object.assign({ language: DT_LANG_ES }, { paging: true, pageLength: 15, order: [], dom: "frtipB", buttons: DT_BUTTONS }));
  }
  function setSpotlight(id, entry) {
    const el = document.getElementById(id); if (!el) return;
    if (!entry || entry.count === 0) { el.innerHTML = '<span class="spotlight-empty">Sin casos vencidos</span>'; return; }
    el.innerHTML = esc(entry.key) + '<span class="spotlight-count">' + entry.count + ' vencido' + (entry.count === 1 ? "" : "s") + '</span>';
  }

  function buildCaseRow(r, includeFecha) {
    const cls = effectiveClass(r);
    // Vencido por Progreso o, aunque el Progreso no avance (p. ej. En Espera), por Condición real de ANS.
    const real = ansReal(r);
    const rowClass = (cls === "Vencido" || real === "Vencido sin atender") ? "row--vencido" : (cls === "Critico" ? "row--critico" : "");
    const prog = effectiveProgreso(r);
    let html = '<tr class="' + rowClass + '">';
    html += '<td>' + esc(r.caso) + '</td>';
    html += '<td>' + nivel1ChipHTML(nivel1Effective(r)) + '</td>';
    if (includeFecha) html += '<td>' + esc(r.fecha_registro) + '</td>';
    html += '<td>' + esc(r.estado) + '</td>';
    html += '<td data-order="' + ANS_REAL.indexOf(real) + '">' + ansRealPillHTML(real) + '</td>';
    html += '<td>' + esc(categoriaCaso(r)) + '</td>';
    html += '<td>' + esc(r.responsable) + '</td>';
    html += '<td data-order="' + esc(r.fecha_estimada_solucion_dt || r.fecha_estimada_solucion || "") + '">' + fechaHoraTxt(r.fecha_estimada_solucion_dt || r.fecha_estimada_solucion, "display") + '</td>';
    html += '<td data-order="' + (r.tiempo_transcurrido_dias || 0) + '">' + fmtDuracion(r.tiempo_transcurrido_dias || 0) + '</td>';
    html += '<td data-order="' + prog + '">' + progressCellHTML(prog, cls) + '</td>';
    html += '</tr>';
    return html;
  }

  /* ---------------------- PESTAÑA CASOS ---------------------- */

  function populateCasosFilterBar() {
    const bar = document.getElementById("casosFilterBar"); if (!bar) return;
    // Dentro de una categoría, cada filtro solo ofrece los valores de esa categoría.
    const base = _casosActiveCat ? STATE.rawCasos.filter(function (r) { return nivel1Effective(r) === _casosActiveCat; }) : STATE.rawCasos;
    function uniqueVals(field) { return Array.from(new Set(base.map(function (r) { return r[field] || ""; }).filter(function (v) { return v && v !== "N/A"; }))).sort(); }
    const fields = [
      // Tipo de servicio solo en "Todas": dentro de una categoría ya está fijo.
      _casosActiveCat ? null : { key: "nivel1", label: "Tipo de servicio", icon: "bi-collection", opts: catsPresentes() },
      { key: "nivel2", label: "Categoría 1", icon: "bi-diagram-2", opts: Array.from(new Set(base.map(cat1))).sort() },
      { key: "nivel3", label: "Categoría 2", icon: "bi-diagram-3", opts: Array.from(new Set(base.map(cat2))).sort() },
      { key: "clasificacion", label: "Clasificación", icon: "bi-exclamation-triangle", opts: CLASIFICACIONES },
      { key: "ansReal", label: "Condición real ANS", icon: "bi-stopwatch", opts: ANS_REAL },
      { key: "autor", label: "Autor", icon: "bi-person-plus", opts: AUTORES_GESTORES },
      { key: "grupo", label: "Grupo", icon: "bi-building", field: "grupo_responsable" },
      { key: "responsable", label: "Responsable", icon: "bi-person", field: "responsable" },
      { key: "estado", label: "Estado", icon: "bi-circle-half", field: "estado" },
      { key: "condicion", label: "Condición", icon: "bi-toggle2-on", opts: CONDICIONES },
      { key: "tipoRegistro", label: "Canal de registro", icon: "bi-tag", field: "tipo_registro" },
      { key: "fuente", label: "Origen", icon: "bi-database", field: "fuente" }
    ].filter(Boolean);
    const dropsHtml = fields.map(function (f) { return buildMsDropHTML(f.key, f.label, f.icon, f.field ? uniqueVals(f.field) : f.opts, CASOS_FILTER); }).join("") + dropsPerfil(CASOS_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="casosFilterDrops">' + dropsHtml + '</div>' +
      '<div class="gfb-dates"><div class="filter-group"><label for="casosFechaDesde">Desde</label>' +
      '<input type="date" id="casosFechaDesde" class="filter-select filter-select--sm"' + (CASOS_FILTER.fechaDesde ? ' value="' + CASOS_FILTER.fechaDesde + '"' : '') + '></div>' +
      '<div class="filter-group"><label for="casosFechaHasta">Hasta</label>' +
      '<input type="date" id="casosFechaHasta" class="filter-select filter-select--sm"' + (CASOS_FILTER.fechaHasta ? ' value="' + CASOS_FILTER.fechaHasta + '"' : '') + '></div></div>' +
      '<button class="gfb-clear" id="casosFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    wireFilterBar("casosFilterBar", "casosFilterDrops", CASOS_FILTER, function () { renderAll(); }, ["casosFechaDesde", "casosFechaHasta"]);
    const clearBtn = document.getElementById("casosFilterClear");
    // "Limpiar" deja los filtros en blanco pero se queda en la categoría actual.
    if (clearBtn) clearBtn.addEventListener("click", function () { resetCasosFilter(); populateCasosFilterBar(); renderAll(); });
  }
  function resetCasosFilter() {
    Object.keys(CASOS_FILTER).forEach(function (k) { CASOS_FILTER[k] = Array.isArray(CASOS_FILTER[k]) ? [] : ""; });
  }

  // Único punto para cambiar la categoría activa de Casos (submenú del sidebar y
  // tarjetas de "Todas"). Cada categoría es su propio espacio: al entrar, los
  // filtros empiezan en blanco y solo ofrecen valores de esa categoría.
  function setCasosCat(cat) {
    _casosActiveCat = cat || null;
    resetCasosFilter();
    populateCasosFilterBar();
    updateViewTitle();
    renderAll();
    window.scrollTo(0, 0);
  }

  function renderNavCasosSub() {
    const sub = document.getElementById("navCasosSub"); if (!sub) return;
    // Conteo por categoría con los filtros de Casos pero sin la categoría activa (lo arma applyCasosFilter).
    const counts = STATE.conteoCats || {};
    const items = [["", "Todas", "bi-collection"]].concat(catsPresentes().map(function (c) { return [c, c, NIVEL1_ICON[c] || "bi-folder"]; }));
    sub.innerHTML = items.map(function (it) {
      const active = (_casosActiveCat || "") === it[0] ? " active" : "";
      const n = it[0] ? (counts[it[0]] || 0) : Object.keys(counts).reduce(function (s, k) { return s + counts[k]; }, 0);
      return '<button class="nav-sub-link' + active + '" data-cat="' + esc(it[0]) + '"><i class="bi ' + it[2] + '"></i><span>' + esc(it[1]) + '</span><span class="nav-sub-count">' + n.toLocaleString("es-CO") + '</span></button>';
    }).join("");
    sub.querySelectorAll(".nav-sub-link").forEach(function (btn) {
      btn.addEventListener("click", function () { switchView("casos"); setCasosCat(this.getAttribute("data-cat")); });
    });
  }

  function renderCasosView() {
    const s = STATE.statsCasos;
    const cats = catsPresentes();

    // Tarjetas por categoría: solo en "Todas". Dentro de una categoría no se ven las demás.
    const overview = document.getElementById("casosCatOverview");
    if (overview) overview.style.display = _casosActiveCat ? "none" : "";
    const tablaTitle = document.getElementById("casosTablaTitle");
    if (tablaTitle) tablaTitle.textContent = _casosActiveCat ? "Casos de " + _casosActiveCat : "Todos los casos";

    const catGrid = document.getElementById("kpiCategoriasGrid");
    if (catGrid && !_casosActiveCat) {
      catGrid.innerHTML = cats.map(function (c) {
        const d = s.porNivel1[c] || { total: 0, vencidos: 0, criticos: 0, riesgo: 0 };
        const key = NIVEL1_KEY[c] || "otro";
        const icon = NIVEL1_ICON[c] || "bi-collection";
        const active = _casosActiveCat === c ? " is-active" : "";
        return ('<div class="kpi-card kpi-card--cat-' + key + active + '" data-cat="' + esc(c) + '" style="cursor:pointer">' +
          '<div class="kpi-label"><i class="bi ' + icon + '"></i> ' + esc(c) + '</div>' +
          '<div class="kpi-value">' + d.total + '</div>' +
          '<div class="kpi-foot">' + d.vencidos + ' vencidos · ' + d.criticos + ' críticos</div></div>');
      }).join("");
      catGrid.querySelectorAll(".kpi-card").forEach(function (card) {
        card.addEventListener("click", function () { setCasosCat(this.getAttribute("data-cat")); });
      });
    }

    const kpiGrid = document.getElementById("kpiCasosGrid");
    if (kpiGrid) {
      kpiGrid.innerHTML =
        kpi("Casos en la vista", s.total, "info", "bi-collection", _casosActiveCat || "todas las categorías") +
        kpiClientes(STATE.casos) +
        kpi("Abiertos", s.abiertos, "info", "bi-folder2-open", pct(s.abiertos, s.total) + "% del total") +
        kpi("Cerrados", s.cerrados, "sla", "bi-check2-all", pct(s.cerrados, s.total) + "% del total") +
        kpi("Cumplimiento ANS", pctCumplimiento(s.ansReal) + "%", "sla", "bi-stopwatch", (s.ansReal["Incumplido"] + s.ansReal["Vencido sin atender"]) + " fuera de ANS · Condición real") +
        kpi("Vencidos abiertos", s.vencidos, "vencido", "bi-x-octagon", s.criticos + " críticos · " + s.riesgo + " en riesgo") +
        kpi("Vencidos cerrados", s.vencidosCerrados, "vencido", "bi-archive", pct(s.vencidosCerrados, s.cerrados) + "% de los cerrados se cerró fuera del ANS") +
        kpi("Tiempo promedio", fmtDuracion(s.avgTiempo), "normal", "bi-clock-history", "transcurrido por caso");
    }
    renderCasosCharts(s, cats);

    // Tabla alimentada con datos (no con HTML): con deferRender solo se crean las
    // filas de la página visible, y al filtrar se reemplazan los datos sin reconstruirla.
    const selAll = "#tableCasosAll";
    if (dtRegistry[selAll]) {
      dtRegistry[selAll].clear().rows.add(STATE.casos).draw();
    } else {
      const txt = function (d) { return esc(d); };
      dtRegistry[selAll] = $(selAll).DataTable({
        language: DT_LANG_ES, data: STATE.casos, deferRender: true,
        columns: [
          // No. de caso + número anterior (proyecto y número del sistema viejo): el número
          // solo se repite entre proyectos (CAE 3483 y PQRS 3483 son casos distintos).
          { data: null, render: function (d, type, r) {
            if (!r.caso_anterior) return esc(r.caso);
            return type === "display" ? esc(r.caso) + '<span class="progress-text"> · ant. ' + esc(r.caso_anterior) + '</span>'
              : r.caso + " " + r.caso_anterior;
          } },
          { data: "fecha_registro", render: txt },
          { data: "estado", render: txt },
          // Condición: Registrado, En Proceso y En Espera cuentan como abiertos (igual que las tarjetas).
          { data: null, render: function (d, type, r) {
            const cond = esFueraReporte(r) ? "Fuera del reporte" : esAbierto(r) ? "Abierto" : "Cerrado";
            if (type === "display" && esFueraReporte(r)) return '<span class="cond-chip cond-chip--fuera" title="Dejó de venir en el export desde ' + esc(r.fuera_export_desde) + ' (p. ej. escalado a un grupo fuera del reporte). Estado: último conocido.">Fuera del reporte</span>';
            return type === "display" ? '<span class="cond-chip cond-chip--' + cond.toLowerCase() + '">' + cond + '</span>' : cond;
          } },
          { data: null, render: function (d, type, r) {
            const c = clasificacionCaso(r);
            if (type === "display") return clasificacionPillHTML(c);
            return type === "sort" ? CLASIFICACIONES.indexOf(c) : c;  // ordena Vencido primero
          } },
          { data: null, render: function (d, type, r) {
            const c = ansReal(r);
            if (type === "display") return ansRealPillHTML(c);
            return type === "sort" ? ANS_REAL.indexOf(c) : c;
          } },
          { data: null, render: function (d, type, r) { const n1 = nivel1Effective(r); return type === "display" ? nivel1ChipHTML(n1) : n1; } },
          { data: null, render: function (d, type, r) { return esc(categoriaCaso(r)); } },
          { data: "autor", render: txt }, { data: "responsable", render: txt },
          { data: "grupo_responsable", render: txt }, { data: "tipo_registro", render: txt },
          { data: null, render: function (d, type, r) { return fechaHoraTxt(r.fecha_estimada_solucion_dt || r.fecha_estimada_solucion, type); } },
          { data: null, render: function (d, type, r) { return fechaHoraTxt(r.fecha_atencion_real_dt || r.fecha_atencion_real, type); } },
          { data: "fecha_modificacion", render: txt },
          { data: null, render: function (d, type, r) { const p = effectiveProgreso(r); return type === "display" ? progressCellHTML(p, effectiveClass(r)) : p; } },
          // Columna oculta para el orden inicial: abiertos primero (si no, quedan al
          // final porque los cerrados del histórico tienen progresos de miles de %).
          { data: null, visible: false, searchable: false, render: function (d, type, r) { return esAbierto(r) ? 1 : 0; } }
        ],
        columnDefs: [{ targets: "_all", defaultContent: "" }],
        createdRow: function (row, r) {
          const cls = clasifAbierto(r);
          if (cls === "Vencido") row.classList.add("row--vencido"); else if (cls === "Critico") row.classList.add("row--critico");
        },
        paging: true, pageLength: 15, order: [[16, "desc"], [15, "desc"]], dom: "frtipB", buttons: DT_BUTTONS
      });
    }
  }

  function renderCasosCharts(s, cats) {
    const recs = STATE.casos;

    // Tendencia: una serie por categoría (o solo la activa).
    const periodContainer = document.getElementById("casosTendPeriod");
    if (periodContainer) { periodContainer.innerHTML = buildPeriodBtnsHTML(true); wireTendencyBtns(periodContainer); }
    const series = _casosActiveCat ? [_casosActiveCat] : cats;
    const tendTitle = document.getElementById("casosTendTitle");
    if (tendTitle) tendTitle.textContent = _casosActiveCat ? "Casos registrados" : "Casos registrados por tipo de servicio";
    if (TENDENCY_PERIOD === "hora") {
      // Franja horaria: barras por hora, apiladas por tipo de servicio.
      const porHora = series.map(function (c) {
        return getTendenciaCounts(recs.filter(function (r) { return nivel1Effective(r) === c; }), "hora", "fecha_registro", CASOS_FILTER);
      });
      const totales = porHora[0] ? porHora[0].map(function (b, h) { return { label: b.label, count: porHora.reduce(function (s, p) { return s + p[h].count; }, 0) }; }) : [];
      const pico = horaPico(totales);
      if (tendTitle) tendTitle.textContent = "Casos por hora de registro" + (pico ? " · pico " + pico.label + " (" + pico.count.toLocaleString("es-CO") + ")" : "");
      ajustarScrollTendencia("casosTendInner", 24);
      renderChart("chartCasosTendencia", "bar", { labels: totales.map(function (b) { return b.label; }),
        datasets: series.map(function (c, i) {
          return { label: c, data: porHora[i].map(function (b) { return b.count; }), backgroundColor: SERIES_PALETTE[i % SERIES_PALETTE.length] };
        }) }, horasOpts(true));
    } else {
    // Todas las series usan el mismo rango (desde el primer caso de la vista) para
    // compartir eje; por años se alinean por etiqueta.
    const desdeMin = fechaMinima(recs, "fecha_registro");
    const porSerie = series.map(function (c) {
      return getTendenciaCounts(recs.filter(function (r) { return nivel1Effective(r) === c; }), TENDENCY_PERIOD, "fecha_registro", CASOS_FILTER, desdeMin);
    });
    const labels = TENDENCY_PERIOD === "año"
      ? Array.from(new Set([].concat.apply([], porSerie).map(function (b) { return b.label; }))).sort()
      : (porSerie[0] || []).map(function (b) { return b.label; });
    const datasets = series.map(function (c, i) {
      const m = {}; porSerie[i].forEach(function (b, j) { m[TENDENCY_PERIOD === "año" ? b.label : j] = b.count; });
      const color = SERIES_PALETTE[i % SERIES_PALETTE.length];
      return { label: c, data: labels.map(function (l, j) { return m[TENDENCY_PERIOD === "año" ? l : j] || 0; }),
        borderColor: color, backgroundColor: color + "22", fill: series.length === 1 };
    });
    ajustarScrollTendencia("casosTendInner", labels.length);
    renderChart("chartCasosTendencia", "line", { labels: labels, datasets: datasets }, lineOptsAncho("casosTendInner"));
    }

    const porNivel2 = {}, porResp = {};
    recs.forEach(function (r) {
      porNivel2[cat1(r)] = (porNivel2[cat1(r)] || 0) + 1;  // Categoría 1
      const resp = r.responsable && r.responsable !== "N/A" ? r.responsable : "Sin asignar";
      porResp[resp] = (porResp[resp] || 0) + 1;
    });
    renderChart("chartCasosNivel2", "bar", toChartDataBar(porNivel2, "#8C0F13", 12), horizontalBarOpts());
    renderCategoriasChart("chartCasosCategorias", recs);
    renderPerfil("casos", _casosActiveCat ? [_casosActiveCat] : CASOS_FILTER.nivel1, CASOS_FILTER.fechaDesde, CASOS_FILTER.fechaHasta, recs);

    // Casos por grupo responsable (hasta 15), apilados en abiertos y cerrados.
    const porGrupo = {};
    recs.forEach(function (r) {
      const g = r.grupo_responsable && r.grupo_responsable !== "N/A" ? r.grupo_responsable : "Sin grupo";
      if (!porGrupo[g]) porGrupo[g] = { abiertos: 0, cerrados: 0, fuera: 0 };
      porGrupo[g][esAbierto(r) ? "abiertos" : esFueraReporte(r) ? "fuera" : "cerrados"]++;
    });
    const topGrupos = Object.keys(porGrupo).sort(function (a, b) {
      return (porGrupo[b].abiertos + porGrupo[b].cerrados + porGrupo[b].fuera) - (porGrupo[a].abiertos + porGrupo[a].cerrados + porGrupo[a].fuera);
    }).slice(0, 15);
    const cvGrupo = document.getElementById("chartCasosGrupo");
    if (cvGrupo && cvGrupo.parentElement) cvGrupo.parentElement.style.height = Math.max(200, topGrupos.length * 30 + 70) + "px";
    renderChart("chartCasosGrupo", "bar", { labels: topGrupos, datasets: [
      { label: "Abiertos", data: topGrupos.map(function (g) { return porGrupo[g].abiertos; }), backgroundColor: "#C0151A" },
      { label: "Cerrados", data: topGrupos.map(function (g) { return porGrupo[g].cerrados; }), backgroundColor: "#9C8C7E" }
    ].concat(topGrupos.some(function (g) { return porGrupo[g].fuera; }) ? [
      { label: "Fuera del reporte", data: topGrupos.map(function (g) { return porGrupo[g].fuera; }), backgroundColor: "#D9CFC6" }] : [])
    }, Object.assign(stackedBarOpts(), { indexAxis: "y", scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } } }));
    renderChart("chartCasosAns", "doughnut", toChartDataDoughnut(s.ansReal, null, ANS_REAL_COLORS), doughnutOpts());
    // En "Todas": ANS por tipo de servicio. Dentro de uno: ANS por Categoría 1 (top 10).
    const ansTitle = document.getElementById("casosAnsCatTitle");
    if (ansTitle) ansTitle.textContent = _casosActiveCat ? "Cumplimiento de ANS por Categoría 1" : "Cumplimiento de ANS por tipo de servicio";
    if (_casosActiveCat) {
      const topSub = sortedEntries(porNivel2, 10).map(function (e) { return e[0]; });
      const ansSub = {};
      recs.forEach(function (r) {
        const c1 = cat1(r);
        if (topSub.indexOf(c1) === -1) return;
        if (!ansSub[c1]) ansSub[c1] = contadorAnsReal();
        ansSub[c1][ansReal(r)]++;
      });
      renderChart("chartCasosAnsCat", "bar", { labels: topSub, datasets: datasetsAnsReal(topSub, function (n2) { return ansSub[n2]; }) }, Object.assign(stackedBarOpts(), { indexAxis: "y", scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } } }));
    } else {
      renderAnsPorCategoria("chartCasosAnsCat", s, cats);
    }
    renderChart("chartCasosEstado", "doughnut", toChartDataDoughnut(countBy(recs, "estado"), null, null), doughnutOpts());
    renderChart("chartCasosResponsables", "bar", toChartDataBar(porResp, "#4A6B8C", 10), horizontalBarOpts());
    renderChart("chartCasosCanal", "doughnut", toChartDataDoughnut(countBy(recs, "tipo_registro"), null, null), doughnutOpts());
  }

  /* ---------------------- PESTAÑA TAREAS ---------------------- */

  function populateTareasFilterBar() {
    const bar = document.getElementById("tareasFilterBar"); if (!bar) return;
    function uniqueVals(field) { return Array.from(new Set(STATE.rawTareas.map(function (t) { return t[field] || ""; }).filter(Boolean))).sort(); }
    const fields = [
      { key: "tipoServicio", label: "Ciclo", icon: "bi-diagram-3", field: "tipo_servicio" },
      { key: "linea", label: "Canal", icon: "bi-headset", field: "linea_atencion" },
      { key: "causa", label: "Causa", icon: "bi-tags", field: "causa" },
      { key: "criterios", label: "Criterios", icon: "bi-list-check", field: "criterios" },
      { key: "responsable", label: "Responsable", icon: "bi-person", field: "responsable" },
      { key: "estado", label: "Estado", icon: "bi-circle-half", field: "estado" }
    ];
    const dropsHtml = fields.map(function (f) { return buildMsDropHTML(f.key, f.label, f.icon, uniqueVals(f.field), TAREAS_FILTER); }).join("");
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="tareasFilterDrops">' + dropsHtml + '</div>' +
      '<div class="gfb-dates"><div class="filter-group"><label for="tareasFechaDesde">Desde</label>' +
      '<input type="date" id="tareasFechaDesde" class="filter-select filter-select--sm"' + (TAREAS_FILTER.fechaDesde ? ' value="' + TAREAS_FILTER.fechaDesde + '"' : '') + '></div>' +
      '<div class="filter-group"><label for="tareasFechaHasta">Hasta</label>' +
      '<input type="date" id="tareasFechaHasta" class="filter-select filter-select--sm"' + (TAREAS_FILTER.fechaHasta ? ' value="' + TAREAS_FILTER.fechaHasta + '"' : '') + '></div></div>' +
      '<button class="gfb-clear" id="tareasFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    wireFilterBar("tareasFilterBar", "tareasFilterDrops", TAREAS_FILTER, function () { renderAll(); }, ["tareasFechaDesde", "tareasFechaHasta"]);
    const clearBtn = document.getElementById("tareasFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      TAREAS_FILTER.tipoServicio = []; TAREAS_FILTER.linea = []; TAREAS_FILTER.causa = []; TAREAS_FILTER.criterios = []; TAREAS_FILTER.responsable = [];
      TAREAS_FILTER.fechaDesde = ""; TAREAS_FILTER.fechaHasta = "";
      initEstadoFilterTareas(); populateTareasFilterBar(); renderAll();
    });
  }

  function renderTareasView() {
    const s = STATE.statsTareas;
    const grid = document.getElementById("kpiTareasGrid");
    if (grid) {
      const topCanal = topEntry(s.porLinea), topCausa = topEntry(s.porCausa);
      grid.innerHTML =
        kpi("Total de tareas", s.total, "info", "bi-list-check", "en la vista filtrada") +
        kpi("Completadas", s.completadas, "sla", "bi-check2-circle", pct(s.completadas, s.total) + "% del total") +
        kpi("Pendientes", s.pendientes, "riesgo", "bi-hourglass-split", pct(s.pendientes, s.total) + "% del total") +
        kpi("Canal más usado", topCanal.key, "info", "bi-headset", topCanal.count + " tareas") +
        kpi("Causa más frecuente", topCausa.key, "critico", "bi-tags", topCausa.count + " tareas");
    }
    renderChart("chartTareasCanal", "doughnut", toChartDataDoughnut(s.porLinea, null, null), doughnutOpts());
    renderChart("chartTareasCausa", "bar", toChartDataBar(s.porCausa, "#8C0F13", 10), horizontalBarOpts());

    // Tendencia con selector de periodo (días, semanas, meses, años), igual que en Casos.
    const periodContainer = document.getElementById("tareasTendPeriod");
    if (periodContainer) { periodContainer.innerHTML = buildPeriodBtnsHTML(false); wireTendencyBtns(periodContainer); }
    const buckets = getTendenciaCounts(STATE.tareas, periodoPara(false), "fecha_creacion", TAREAS_FILTER);
    ajustarScrollTendencia("tareasTendInner", buckets.length);
    renderChart("chartTareasTendencia", "line", { labels: buckets.map(function (b) { return b.label; }),
      datasets: [{ label: "Tareas creadas", data: buckets.map(function (b) { return b.count; }), borderColor: "#4A6B8C", backgroundColor: "#4A6B8C22", fill: true }] },
      lineOptsAncho("tareasTendInner", { plugins: { legend: { display: false } } }));

    // Tareas por responsable (top 15 por total), apiladas en completadas y pendientes.
    const porResp = {};
    STATE.tareas.forEach(function (t) {
      const r = t.responsable && t.responsable !== "N/A" ? t.responsable : "Sin asignar";
      if (!porResp[r]) porResp[r] = { completadas: 0, pendientes: 0 };
      porResp[r][tareaCompletada(t) ? "completadas" : "pendientes"]++;
    });
    const topResp = Object.keys(porResp).sort(function (a, b) {
      return (porResp[b].completadas + porResp[b].pendientes) - (porResp[a].completadas + porResp[a].pendientes);
    }).slice(0, 15);
    const wrapResp = document.getElementById("chartTareasResponsable");
    if (wrapResp && wrapResp.parentElement) wrapResp.parentElement.style.height = Math.max(200, topResp.length * 34 + 70) + "px";
    renderChart("chartTareasResponsable", "bar", { labels: topResp, datasets: [
      { label: "Completadas", data: topResp.map(function (r) { return porResp[r].completadas; }), backgroundColor: "#2a7a3b" },
      { label: "Pendientes", data: topResp.map(function (r) { return porResp[r].pendientes; }), backgroundColor: "#D9A441" }
    ] }, Object.assign(stackedBarOpts(), { indexAxis: "y", scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } } }));

    const selT = "#tableTareas";
    if (dtRegistry[selT]) { try { dtRegistry[selT].destroy(); } catch (e) {} delete dtRegistry[selT]; }
    const tbody = document.querySelector(selT + " tbody");
    if (tbody) {
      tbody.innerHTML = STATE.tareas.slice().sort(function (a, b) { return (b.fecha_creacion || "").localeCompare(a.fecha_creacion || ""); }).map(function (t) {
        const rowClass = tareaCompletada(t) ? "" : "row--critico";
        return ('<tr class="' + rowClass + '"><td>' + esc(t.fecha_creacion) + '</td><td>' + esc(t.asunto) + '</td><td>' + esc(t.estado) + '</td>' +
          '<td>' + esc(t.tipo_servicio) + '</td><td>' + esc(t.linea_atencion) + '</td><td>' + esc(t.causa) + '</td><td>' + esc(t.criterios) + '</td><td>' + esc(t.responsable) + '</td></tr>');
      }).join("");
    }
    dtRegistry[selT] = $(selT).DataTable(Object.assign({ language: DT_LANG_ES }, { paging: true, pageLength: 15, order: [], dom: "frtipB", buttons: DT_BUTTONS }));
  }

  /* ---------------------- RESPONSABLES (Casos + Tareas combinados) ---------------------- */

  /* Sección unificada (pedido de Natalia, 2026-10-28): UNA tabla por persona, UN período para
     toda la sección (día, semana, mes o rango) y los MISMOS filtros para todo. Reemplaza la
     tabla "Desempeño por responsable", que contaba el histórico por fecha de registro y no
     cuadraba con la Gestión del período.
     Filtros de casos (tipo de servicio, canal de registro y grupo del caso): aplican a todas
     las columnas, KPIs, comparativa y detalle. Las tareas no tienen canal ni grupo: no se
     filtran por ellos. El filtro de Responsable elige qué personas aparecen. */
  function pasaFiltroCasoResp(r) {
    if (RESP_FILTER.nivel1.length && RESP_FILTER.nivel1.indexOf(nivel1Effective(r)) === -1) return false;
    if (RESP_FILTER.tipoRegistro.length && RESP_FILTER.tipoRegistro.indexOf(r.tipo_registro) === -1) return false;
    if (RESP_FILTER.grupo.length && RESP_FILTER.grupo.indexOf(r.grupo_responsable) === -1) return false;
    return pasaPerfilCaso(RESP_FILTER, r);
  }
  function hayFiltroCasoResp() { return !!(RESP_FILTER.nivel1.length || RESP_FILTER.tipoRegistro.length || RESP_FILTER.grupo.length || RESP_FILTER.nivelEstudio.length || RESP_FILTER.periodicidad.length || RESP_FILTER.planEstudio.length); }

  // Personas a evaluar: responsables de los casos filtrados y (sin filtros de casos) quienes solo
  // tienen tareas; con "Solo asesores del CAE", también los asesores sin casos en la vista.
  function personasResp(rg) {
    const lista = [], visto = {};
    const agregar = function (nm) { if (nm && nm !== "N/A" && !visto[nm]) { visto[nm] = true; lista.push(nm); } };
    STATE.rawCasos.forEach(function (r) { if (pasaFiltroCasoResp(r)) agregar(r.responsable); });
    if (!hayFiltroCasoResp()) STATE.rawTareas.forEach(function (t) {
      if (t.responsable && !lista.some(function (k) { return namesMatch(t.responsable, k); })) agregar(t.responsable);
    });
    if (_respSoloAsesores) AUTORES_GESTORES.forEach(function (a) { if (!lista.some(function (k) { return namesMatch(k, a); })) agregar(a); });
    const apoyo = _respSoloAsesores ? personasApoyoCAE(rg) : {};
    return lista.filter(function (nm) {
      if (RESP_FILTER.responsable.length && RESP_FILTER.responsable.indexOf(nm) === -1) return false;
      const s = salidaAsesor(nm);
      return !_respSoloAsesores || (esAsesorCAE(nm) && !(s && rg.desde > s)) || !!apoyo[nm];
    });
  }
  /* Apoyo CAE (Natalia, 2026-12-01): con "Solo asesores del CAE" también aparecen quienes atienden el
     grupo "Gestores de CAE - Apoyo". El equipo de apoyo cambia (monitores), así que no es una lista fija:
     entra quien es responsable de un caso de ese grupo registrado, atendido o cerrado en el período, o
     que tiene uno abierto hoy. */
  const GRUPO_APOYO_CAE = "Gestores de CAE - Apoyo";
  // Las tareas no traen grupo: las del apoyo se asignan al usuario genérico "Apoyo Gestor CAE"
  // (1.208 tareas desde oct-2026). Con "Solo asesores del CAE" aparece con sus tareas aunque no tenga casos.
  function esUsuarioApoyoCAE(nombre) { return /^apoyo gestor cae$/i.test(String(nombre || "").trim()); }
  function personasApoyoCAE(rg) {
    const m = {};
    STATE.rawTareas.forEach(function (t) { if (esUsuarioApoyoCAE(t.responsable)) m[t.responsable] = true; });
    STATE.rawCasos.forEach(function (r) {
      if (r.grupo_responsable !== GRUPO_APOYO_CAE || !r.responsable || !pasaFiltroCasoResp(r)) return;
      if (enRango(r.fecha_registro, rg) || enRango(r.fecha_atencion_real, rg) || enRango(r.fecha_cierre, rg) || esAbierto(r)) m[r.responsable] = true;
    });
    return m;
  }
  /* ---------- Evaluación por período (día / semana / mes) ----------
     Por persona, en el rango de rangoGestion():
       - Registrados: casos que creó (Autor) con fecha de registro en el rango. Cuentan
         igual los que resolvió y los que pasó a otra área (no se evalúa el escalamiento).
       - Asignados: casos de los que es Responsable pero NO Autor (se los asignó Aranda u
         otra persona) con fecha de registro en el rango.
       - Desarrollados: casos de los que es Responsable con atención real en el rango (incluye
         los que le asigna el sistema). Los cierres NO cuentan: los hace el sistema (Natalia,
         2026-10-28), también los de casos sin atención previa.
       - Modificaciones: veces que trabajó casos como responsable según el historial (gestionesReales).
       - Gestionados: casos distintos que registró (autor) o que, como responsable, atendió
         o modificó (historial, sin asignaciones ni cierres) en el rango. La fecha de modificación del
         export ya no se usa: Aranda la cambia al asignar, aunque el asesor no haya trabajado el caso.
       - ANS real y horas de atención de lo que atendió en el rango (horas: solo casos
         nacidos en el Aranda nuevo; los migrados conservan su fecha de registro original).
       - Pendientes: foto de HOY (abiertos, vencidos sin atender, antigüedad), no del rango.
     Atribución: Responsable ACTUAL del caso (el export no dice quién hizo cada cambio;
     el historial que guarda el pipeline desde 2026-10-01 permitirá afinarlo). */
  function nombreNorm(r) { if (r._nResp === undefined) r._nResp = normalizeName(r.responsable); return r._nResp; }
  function autorNorm(r) { if (r._nAutor === undefined) r._nAutor = normalizeName(r.autor); return r._nAutor; }
  function enRango(v, rg) { const s = (fechaValida(v) || "").slice(0, 10); return s !== "" && s >= rg.desde && s <= rg.hasta; }
  function mismaPersona(a, b) { return a === b || (a && b && (a.indexOf(b) === 0 || b.indexOf(a) === 0)); }
  function mediana(arr) {
    if (!arr.length) return null;
    const s = arr.slice().sort(function (a, b) { return a - b; }), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  /* ---------- Modificaciones reales (historial de cambios del pipeline, desde 2026-10-01) ----------
     data/eventos.json trae cada cambio detectado entre sincronizaciones (estado, fechas,
     responsable, grupo…) con el responsable del momento. Una "modificación" del asesor es un
     grupo de cambios de un caso en una misma sincronización que:
       - tiene trabajo sobre el caso (estado, fecha de modificación o atención; un cambio a
         "Cerrado" no, porque lo hace el sistema), y
       - NO cambia el responsable ni el grupo (eso es una asignación o reasignación).
     Se atribuye al responsable que tenía el caso en ese momento. Cuenta veces, no casos; varias
     modificaciones entre dos sincronizaciones cuentan como una. */
  const CAMPOS_TRABAJO = ["estado", "fecha_modificacion", "fecha_modificacion_dt", "fecha_atencion_real", "fecha_cierre"];
  const CAMPOS_ASIGNACION = ["responsable", "grupo_responsable"];
  // Texto legible de lo que cambió en una modificación (para el detalle de la evaluación).
  const NOMBRE_CAMPO = { estado: "estado", fecha_modificacion: "fecha de modificación", fecha_modificacion_dt: "hora de modificación",
    fecha_atencion_real: "atención real", fecha_cierre: "cierre", creado: "registrado ya en estado" };
  // ISO con zona (p. ej. "2026-10-02T15:12:42+00:00") -> "2026-10-02 10:12" en hora local.
  function horaLocal(iso) {
    const d = new Date(iso); if (isNaN(d)) return "";
    const p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function describirCambios(cambios) {
    return cambios.filter(function (x) { return NOMBRE_CAMPO[x.campo] && x.campo !== "fecha_modificacion"; }).map(function (x) {
      if (x.campo === "creado") return "registrado y ya " + x.despues;
      if (x.campo === "estado") return "estado " + (x.antes || "—") + " → " + (x.despues || "—");
      if (x.campo === "fecha_modificacion_dt") return "modificado " + String(x.despues || "").replace("T", " ").slice(0, 16);
      if (!fechaValida(x.despues)) return "se quitó la " + NOMBRE_CAMPO[x.campo] + " (antes " + String(x.antes || "").replace("T", " ").slice(0, 16) + ")";
      return NOMBRE_CAMPO[x.campo] + " " + String(x.despues).replace("T", " ").slice(0, 16);
    }).join(" · ") || "modificado";
  }
  function gestionesReales() {
    const ev = STATE.eventos;
    if (!ev || !ev.eventos) return [];
    if (STATE._gestionesDe === ev.generado_en) return STATE._gestiones;
    const grupos = {};
    // Una fecha (modificación o atención real) cuenta como cambio solo si trae una fecha nueva y posterior:
    // si la exportación la trae vacía ("N/A") o vuelve a traer una fecha vieja, no es trabajo de nadie
    // (2026-11-12 la exportación vació la fecha de modificación de 150 casos cerrados).
    const fechaNueva = function (x) {
      if (["fecha_modificacion", "fecha_modificacion_dt", "fecha_atencion_real"].indexOf(x.campo) === -1) return true;
      if (!fechaValida(x.despues)) return false;
      const nueva = String(x.despues).slice(0, 10);
      if (fechaValida(x.antes)) return String(x.despues) > String(x.antes);
      const det = new Date(x.detectado_en), lim = new Date(det.getTime() - 3 * 86400000);
      return nueva >= lim.getFullYear() + "-" + String(lim.getMonth() + 1).padStart(2, "0") + "-" + String(lim.getDate()).padStart(2, "0");
    };
    ev.eventos.forEach(function (x) {
      if (!fechaNueva(x)) return;
      const k = x.llave + "|" + x.detectado_en;
      if (!grupos[k]) grupos[k] = { llave: x.llave, campos: {}, cambios: [], responsable: x.responsable, fecha: null, detectado: x.detectado_en, estadoCreado: null, origen: x.origen };
      if (x.campo === "creado") grupos[k].estadoCreado = x.despues;
      const g = grupos[k]; g.campos[x.campo] = true; g.cambios.push(x);
      if (x.campo === "fecha_modificacion_dt" && fechaValida(x.despues)) g.fecha = String(x.despues).slice(0, 10);
      else if (!g.fecha && fechaValida(x.fecha_modificacion)) g.fecha = String(x.fecha_modificacion).slice(0, 10);
    });
    const out = [];
    Object.keys(grupos).forEach(function (k) {
      const g = grupos[k];
      // Caso que aparece por primera vez ya trabajado (p. ej. registrado y solucionado entre dos
      // sincronizaciones) por quien lo registró y es su responsable: también cuenta como gestión.
      let creadoTrabajado = false;
      if (g.campos.creado && g.estadoCreado && g.estadoCreado !== "Registrado") {
        const r = casoPorLlave(g.llave);
        creadoTrabajado = !!(r && autorNorm(r) && autorNorm(r) === normalizeName(g.responsable));
      }
      // El cierre lo hace el sistema, no el asesor (Natalia, 2026-10-28 y 2026-11-12): una sincronización
      // que trae un cambio a "Cerrado" (desde cualquier estado) o un caso que aparece ya Cerrado nunca
      // es una modificación, aunque traiga también la atención real. Esa atención ya cuenta como
      // "Desarrollado" en su propia fecha; acreditarla aquí la contaba otra vez, en la fecha del cierre.
      const cierreSistema = g.estadoCreado === "Cerrado" || g.cambios.some(function (x) { return x.campo === "estado" && x.despues === "Cerrado"; });
      const trabajo = !cierreSistema && (creadoTrabajado || CAMPOS_TRABAJO.some(function (c) { return c !== "fecha_cierre" && g.campos[c]; }));
      const asignacion = CAMPOS_ASIGNACION.some(function (c) { return g.campos[c]; });
      if (!trabajo || asignacion || !g.responsable) return;
      // Sin fecha de Aranda, la del día en que se detectó (hora local).
      if (!g.fecha) { const d = new Date(g.detectado); g.fecha = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
      out.push({ llave: g.llave, n: normalizeName(g.responsable), fecha: g.fecha, detectado: g.detectado, detalle: describirCambios(g.cambios), reconstruido: g.origen === "reconstruido" });
    });
    STATE._gestiones = out; STATE._gestionesDe = ev.generado_en;
    return out;
  }
  // Primer día con historial: antes de esa fecha no se pueden contar modificaciones.
  function historialDesde() {
    const ev = STATE.eventos; if (!ev || !ev.desde) return null;
    const d = new Date(ev.desde);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function casoPorLlave(llave) {
    if (STATE._porLlaveDe !== STATE.rawCasos) { STATE._porLlave = {}; STATE.rawCasos.forEach(function (r) { STATE._porLlave[r.llave] = r; }); STATE._porLlaveDe = STATE.rawCasos; }
    return STATE._porLlave[llave];
  }

  // filas (opcional): si se pasa un arreglo, se llena con cada caso o tarea que cuenta y por qué
  // (detalle de la evaluación). Las mismas reglas producen los números y el detalle.
  function evaluarPersona(nombre, rg, filas) {
    const fila = function (indicador, r, fecha, detalle, gestiona) {
      if (filas) filas.push({ indicador: indicador, caso: r ? r.caso : "", fecha: fecha || "", detalle: detalle, gestiona: gestiona,
        estado: r ? (esFueraReporte(r) ? r.estado + " (fuera del reporte)" : r.estado) : "", n1: r ? nivel1Effective(r) : "", categoria: r ? categoriaCaso(r) : "" });
    };
    const fh = function (v) { return (fechaValida(v) || "").replace("T", " ").slice(0, 16); };
    const n = normalizeName(nombre), hoy = new Date(isoToday() + "T00:00:00");
    const e = { nombre: nombre, registrados: 0, asignados: 0, desarrollados: 0, modificados: 0, gestionados: 0, tareas: 0, clientesSet: new Set(),
      ansCumplido: 0, ansIncumplido: 0, horas: [], abiertos: 0, vencidosSinAtender: 0, criticos: 0, edades: [],
      cerrados: 0, fueraAns: 0, tareasPendientes: 0, tareasFallidas: 0, categorias: {} };
    const llaves = new Set();
    STATE.rawCasos.forEach(function (r) {
      if (!pasaFiltroCasoResp(r)) return;
      if (autorNorm(r) === n && enRango(r.fecha_registro, rg)) {
        e.registrados++; llaves.add(r.llave); if (r.cliente_id) e.clientesSet.add(r.cliente_id);
        fila("Registrado", r, fh(r.fecha_registro_dt || r.fecha_registro), "lo registró (autor)" + (nombreNorm(r) === n ? " y es el responsable" : " · responsable actual: " + (r.responsable || "—")), true);
      }
      if (nombreNorm(r) !== n) return;
      // Asignados: es responsable pero no autor (se lo asignó Aranda u otra persona) y llegó en el período.
      if (autorNorm(r) !== n && enRango(r.fecha_registro, rg)) {
        e.asignados++;
        fila("Asignado", r, fh(r.fecha_registro_dt || r.fecha_registro), "es responsable sin ser autor (llegó por asignación)", false);
      }
      const at = enRango(r.fecha_atencion_real, rg);
      if (at) {
        e.desarrollados++; llaves.add(r.llave); if (r.cliente_id) e.clientesSet.add(r.cliente_id);
        fila("Desarrollado", r, fh(r.fecha_atencion_real_dt || r.fecha_atencion_real), "atención real " + fh(r.fecha_atencion_real_dt || r.fecha_atencion_real) + " · ANS: " + ansReal(r), true);
      }
      if (at) {
        const res = ansReal(r);
        if (res === "Cumplido") e.ansCumplido++; else if (res === "Incumplido") e.ansIncumplido++;
        if (r.fuente === "nuevo" && !r.caso_anterior && fechaValida(r.fecha_registro_dt) && fechaValida(r.fecha_atencion_real_dt)) {
          const h = (new Date(r.fecha_atencion_real_dt) - new Date(r.fecha_registro_dt)) / 3600000;
          if (h >= 0) e.horas.push(h);
        }
      }
      // Cerrados en el período (por fecha de cierre; aprobado por Natalia, 2026-10-28) y, de esos,
      // fuera del ANS por Condición real. Un Solucionado sin fecha de cierre cuenta cuando se cierre.
      if (esCerrado(r) && enRango(r.fecha_cierre, rg)) {
        e.cerrados++;
        if (ansReal(r) === "Incumplido") {
          e.fueraAns++;
          fila("Cerrado fuera de ANS", r, fh(r.fecha_cierre), "cerrado el " + fh(r.fecha_cierre) + " · atención real " + (fh(r.fecha_atencion_real_dt || r.fecha_atencion_real) || "—") +
            " · fecha estimada " + (fh(r.fecha_estimada_solucion_dt || r.fecha_estimada_solucion) || "—"), false);
        }
      }
      if (esAbierto(r)) {
        e.abiertos++;
        const cls = clasifAbierto(r);  // misma regla que las demás tablas
        if (cls === "Vencido") e.vencidosSinAtender++; else if (cls === "Critico") e.criticos++;
        if (fechaValida(r.fecha_registro)) e.edades.push((hoy - new Date(r.fecha_registro.slice(0, 10) + "T00:00:00")) / 86400000);
      }
    });
    // Modificaciones reales del historial (sin asignaciones), como responsable en ese momento.
    // Antes de que exista historial no se pueden contar: queda en null ("—").
    const desde = historialDesde();
    if (!desde || rg.hasta < desde) e.modificados = null;
    else gestionesReales().forEach(function (g) {
      if (g.n !== n || g.fecha < rg.desde || g.fecha > rg.hasta) return;
      const r = casoPorLlave(g.llave);
      if (r && !pasaFiltroCasoResp(r)) return;
      e.modificados++;
      fila("Modificación", r, g.fecha, g.detalle + " · detectado en la sincronización del " + horaLocal(g.detectado) + (g.reconstruido ? " (reconstruido de fotos anteriores)" : ""), true);
      llaves.add(g.llave); if (r && r.cliente_id) e.clientesSet.add(r.cliente_id);
    });
    STATE.rawTareas.forEach(function (t) {
      if (!mismaPersona(nombreNorm(t), n)) return;
      const fallida = esLlamadaFallida(t);
      if (fallida && enRango(t.fecha_creacion, rg)) e.tareasFallidas++;  // siempre se informa cuántas hay, se cuenten o no
      if (!tareaCuentaResp(t)) return;
      if (!tareaCompletada(t)) e.tareasPendientes++;  // carga de hoy, no del período
      if (!enRango(t.fecha_creacion, rg)) return;
      e.tareas++;
      if (filas) filas.push({ indicador: "Tarea", caso: fallida ? "(tarea · llamada fallida)" : "(tarea)", fecha: t.fecha_creacion, detalle: [t.linea_atencion, t.causa, t.asunto].filter(function (v) { return v && v !== "N/A"; }).join(" · "),
        gestiona: false, estado: t.estado, n1: "", categoria: t.criterios && t.criterios !== "N/A" ? t.criterios : "" });
    });
    e.gestionados = llaves.size;
    e.canales = {};
    llaves.forEach(function (k) {
      const r = casoPorLlave(k);
      // Caso modificado que ya no viene en los datos: cuenta igual, para que el canal sume lo mismo que Gestionados.
      if (!r) { e.canales["Sin dato del caso"] = (e.canales["Sin dato del caso"] || 0) + 1; return; }
      const c = categoriaCaso(r), cn = r.tipo_registro && r.tipo_registro !== "N/A" ? r.tipo_registro : "Sin canal";
      e.categorias[c] = (e.categorias[c] || 0) + 1; e.canales[cn] = (e.canales[cn] || 0) + 1;
    });
    e.clientes = e.clientesSet.size;  // clientes distintos detrás de sus casos gestionados
    e.ansPct = (e.ansCumplido + e.ansIncumplido) ? pct(e.ansCumplido, e.ansCumplido + e.ansIncumplido) : null;
    e.horasMediana = mediana(e.horas);
    e.edadPromedio = e.edades.length ? e.edades.reduce(function (s, v) { return s + v; }, 0) / e.edades.length : null;
    e.actividad = e.gestionados + e.tareas;
    return e;
  }
  // Clientes distintos entre varias personas (un cliente atendido por dos asesores cuenta una vez).
  function clientesUnion(evals) {
    const todos = new Set();
    evals.forEach(function (e) { e.clientesSet.forEach(function (c) { todos.add(c); }); });
    return todos.size;
  }
  function esAsesorCAE(nombre) { return AUTORES_GESTORES.some(function (a) { return namesMatch(a, nombre); }); }
  // Mediana de atención (horas) con el mismo formato de los tiempos promedio: "0 d 2 h 15 min".
  function fmtHoras(h) { return h === null ? "—" : fmtDuracion(h / 24); }
  // Versión corta para la tabla: "2 h 30 m" o "4 d 5 h".
  function fmtHorasCorto(h) {
    if (h === null) return "—";
    const min = Math.round(h * 60), d = Math.floor(min / 1440), hh = Math.floor((min % 1440) / 60), mm = min % 60;
    return d ? d + " d " + hh + " h" : hh + " h " + mm + " m";
  }

  function populateRespFilterBar() {
    const bar = document.getElementById("respFilterBar"); if (!bar) return;
    const respSet = new Set(), grupoSet = new Set(), canalSet = new Set();
    STATE.rawCasos.forEach(function (r) { if (r.responsable) respSet.add(r.responsable); if (r.grupo_responsable) grupoSet.add(r.grupo_responsable); if (r.tipo_registro) canalSet.add(r.tipo_registro); });
    const dropsHtml = buildMsDropHTML("responsable", "Responsable", "bi-person", Array.from(respSet).sort(), RESP_FILTER) +
      buildMsDropHTML("grupo", "Grupo", "bi-building", Array.from(grupoSet).sort(), RESP_FILTER) +
      buildMsDropHTML("nivel1", "Tipo de servicio", "bi-collection", catsPresentes(), RESP_FILTER) +
      buildMsDropHTML("tipoRegistro", "Canal de registro", "bi-tag", Array.from(canalSet).sort(), RESP_FILTER) + dropsPerfil(RESP_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="respFilterDrops">' + dropsHtml + '</div>' +
      '<button class="gfb-clear" id="respFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    wireFilterBar("respFilterBar", "respFilterDrops", RESP_FILTER, function () { renderResponsablesContent(); }, []);
    const clearBtn = document.getElementById("respFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      RESP_FILTER.responsable = []; RESP_FILTER.grupo = []; RESP_FILTER.nivel1 = []; RESP_FILTER.tipoRegistro = []; RESP_FILTER.nivelEstudio = []; RESP_FILTER.periodicidad = []; RESP_FILTER.planEstudio = [];
      populateRespFilterBar(); renderResponsablesContent();
    });
  }

  function renderResponsables() { populateRespFilterBar(); renderResponsablesContent(); }

  // Período de toda la sección: el día elegido, su semana (lunes a domingo), su mes o un rango
  // (RESP_FILTER.fechaDesde / fechaHasta; si falta un extremo, se usa la fecha elegida).
  function rangoGestion() {
    const p = function (n) { return String(n).padStart(2, "0"); };
    const iso = function (d) { return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); };
    if (_respPeriodo === "rango") {
      let a = RESP_FILTER.fechaDesde || _respDia, b = RESP_FILTER.fechaHasta || _respDia;
      if (a > b) { const t = a; a = b; b = t; }
      return { desde: a, hasta: b, nombre: "rango", texto: "del " + a + " al " + b };
    }
    const ref = new Date(_respDia + "T00:00:00");
    if (_respPeriodo === "semana") {
      const lunes = new Date(ref); lunes.setDate(ref.getDate() - ((ref.getDay() + 6) % 7));
      const domingo = new Date(lunes); domingo.setDate(lunes.getDate() + 6);
      return { desde: iso(lunes), hasta: iso(domingo), nombre: "semana", texto: "semana del " + iso(lunes) + " al " + iso(domingo) };
    }
    if (_respPeriodo === "mes") {
      const ini = new Date(ref.getFullYear(), ref.getMonth(), 1), fin = new Date(ref.getFullYear(), ref.getMonth() + 1, 0);
      return { desde: iso(ini), hasta: iso(fin), nombre: "mes", texto: ref.toLocaleDateString("es-CO", { month: "long", year: "numeric" }) };
    }
    return { desde: _respDia, hasta: _respDia, nombre: "día", texto: _respDia === isoToday() ? "hoy" : _respDia };
  }

  // Controles del período (fecha, día/semana/mes y casillas de filtro).
  function wireControlesPeriodo() {
    const input = document.getElementById("respDia");
    if (input) {
      input.value = _respDia;
      if (!input._wired) { input._wired = true; input.addEventListener("change", function () { _respDia = this.value || isoToday(); renderResponsablesContent(); }); }
    }
    const esRango = _respPeriodo === "rango";
    const fechaUna = document.getElementById("respFechaUna"), fechaRango = document.getElementById("respFechaRango");
    if (fechaUna) fechaUna.style.display = esRango ? "none" : "";
    if (fechaRango) fechaRango.style.display = esRango ? "" : "none";
    ["respDesde", "respHasta"].forEach(function (id, i) {
      const el = document.getElementById(id); if (!el) return;
      const campo = i ? "fechaHasta" : "fechaDesde";
      el.value = RESP_FILTER[campo] || _respDia;
      if (!el._wired) { el._wired = true; el.addEventListener("change", function () { RESP_FILTER[campo] = this.value; renderResponsablesContent(); }); }
    });
    const btns = document.getElementById("respPeriodoBtns");
    if (btns) btns.querySelectorAll(".tend-btn").forEach(function (b) {
      b.classList.toggle("tend-btn--active", b.getAttribute("data-periodo") === _respPeriodo);
      if (!b._wired) { b._wired = true; b.addEventListener("click", function () { _respPeriodo = this.getAttribute("data-periodo"); renderResponsablesContent(); }); }
    });
    const solo = document.getElementById("respSoloDia");
    if (solo) {
      solo.checked = _respSoloDia;
      if (!solo._wired) { solo._wired = true; solo.addEventListener("change", function () { _respSoloDia = this.checked; renderResponsablesContent(); }); }
    }
    const asesores = document.getElementById("respSoloAsesores");
    if (asesores) {
      asesores.checked = _respSoloAsesores;
      if (!asesores._wired) { asesores._wired = true; asesores.addEventListener("change", function () { _respSoloAsesores = this.checked; renderResponsablesContent(); }); }
    }
    const fallidas = document.getElementById("respConFallidas");
    if (fallidas) {
      fallidas.checked = _respConFallidas;
      if (!fallidas._wired) { fallidas._wired = true; fallidas.addEventListener("change", function () { _respConFallidas = this.checked; renderResponsablesContent(); }); }
    }
  }

  // KPIs y tabla única de la sección. Los KPIs son la suma de la tabla (salvo Clientes, que no
  // repite un cliente atendido por dos personas, y la mediana, sobre todas las atenciones).
  function renderEvaluacion(evals, rg) {
    const titulo = document.getElementById("respGestionTitulo");
    if (titulo) titulo.textContent = { "día": "Gestión del día", "semana": "Gestión de la semana", "mes": "Gestión del mes", "rango": "Gestión del período" }[rg.nombre];
    document.querySelectorAll(".resp-per-lbl").forEach(function (el) { el.textContent = rg.nombre; });
    const sum = function (k) { return evals.reduce(function (s, e) { return s + (e[k] || 0); }, 0); };
    const todasHoras = [].concat.apply([], evals.map(function (e) { return e.horas; }));
    const activos = evals.filter(function (e) { return e.actividad > 0; }).sort(function (a, b) { return b.actividad - a.actividad; });
    const atendidosAns = sum("ansCumplido") + sum("ansIncumplido");
    const hayHist = evals.some(function (e) { return e.modificados !== null; });
    // Seis indicadores clave (rediseño pedido por Natalia, 2026-10-28); el resto está en la tabla.
    const grid = document.getElementById("kpiRespDia");
    if (grid) grid.innerHTML =
      kpi("Casos gestionados", sum("gestionados"), "info", "bi-calendar-check", rg.texto + " · " + activos.length + " personas con gestión") +
      kpi("Clientes atendidos", clientesUnion(evals), "info", "bi-person-vcard", "clientes distintos detrás de esos casos") +
      kpi("Desarrollados", sum("desarrollados"), "sla", "bi-check2-circle", sum("registrados") + " registrados · " + sum("asignados") + " asignados · " +
        (hayHist ? sum("modificados") : "—") + " modificaciones · " + sum("tareas") + " tareas") +
      kpi("ANS cumplido", atendidosAns ? pct(sum("ansCumplido"), atendidosAns) + "%" : "—", "sla", "bi-stopwatch",
        "de " + atendidosAns + " atendidos · " + sum("fueraAns") + " de " + sum("cerrados") + " cerrados fuera de ANS") +
      kpi("Mediana de atención", fmtHoras(mediana(todasHoras)), "normal", "bi-clock-history", "del registro a la atención real (" + todasHoras.length + " casos)") +
      kpi("Vencidos abiertos hoy", sum("vencidosSinAtender"), "vencido", "bi-x-octagon", "de " + sum("abiertos") + " abiertos · " + sum("criticos") + " críticos · " + sum("tareasPendientes") + " tareas pendientes");
    renderGraficosResp(evals);

    const sel = "#tableRespEval";
    if (dtRegistry[sel]) { try { dtRegistry[sel].destroy(); } catch (x) {} delete dtRegistry[sel]; }
    const tbody = document.querySelector(sel + " tbody");
    const celda = function (v, texto) { return '<td data-order="' + v + '">' + (texto === undefined ? v : texto) + '</td>'; };
    // Las cifras que tienen filas en el detalle se pueden abrir: clic -> detalle filtrado por ese indicador.
    const celdaVer = function (v, ind, texto) {
      return '<td data-order="' + v + '" data-ind="' + esc(ind) + '" class="resp-ver" title="Ver los casos de “' + esc(ind || "todos") + '”">' + (texto === undefined ? v : texto) + '</td>';
    };
    const badge = function (v, cls) { return v ? '<span class="resp-badge resp-badge--' + cls + '">' + v + '</span>' : "0"; };
    const apoyoMap = personasApoyoCAE(rg);
    const tagApoyo = function (nm) { return !esAsesorCAE(nm) && apoyoMap[nm] ? '<br><span class="tag-apoyo" title="Atiende casos del grupo Gestores de CAE - Apoyo en el período">Apoyo CAE</span>' : ''; };
    if (tbody) tbody.innerHTML = evals.map(function (e) {
      const rowCls = e.vencidosSinAtender > 0 ? " row--vencido" : (e.criticos > 0 ? " row--critico" : "");
      return '<tr class="resp-row' + rowCls + '" data-resp="' + esc(e.nombre) + '">' +
        '<td><strong>' + esc(e.nombre) + '</strong>' + (salidaAsesor(e.nombre) ? '<br><span class="tag-retirado" title="Ya no está en el CAE · último día: ' + esc(salidaAsesor(e.nombre)) + '">ya no está en el CAE</span>' : '') + tagApoyo(e.nombre) + '</td>' +
        celdaVer(e.gestionados, "", '<strong>' + e.gestionados + '</strong>') + celdaVer(e.registrados, "Registrado") + celdaVer(e.asignados, "Asignado") + celdaVer(e.desarrollados, "Desarrollado") +
        celdaVer(e.modificados === null ? -1 : e.modificados, "Modificación", e.modificados === null ? "—" : e.modificados) +
        celdaVer(e.tareas, "Tarea", e.tareas + (e.tareasFallidas ? ' <span class="resp-de" title="Llamadas fallidas del período">' + (_respConFallidas ? "incl. " : "sin ") + e.tareasFallidas + ' fallida' + (e.tareasFallidas === 1 ? "" : "s") + '</span>' : "")) +
        celda(e.ansPct === null ? -1 : e.ansPct, e.ansPct === null ? "—" : e.ansPct + "%") +
        celda(e.horasMediana === null ? 1e9 : e.horasMediana, fmtHorasCorto(e.horasMediana)) +
        celdaVer(e.fueraAns, "Cerrado fuera de ANS", e.fueraAns + ' <span class="resp-de">de ' + e.cerrados + '</span>') +
        celda(e.abiertos) + celda(e.vencidosSinAtender, badge(e.vencidosSinAtender, "vencido")) + celda(e.criticos, badge(e.criticos, "critico")) +
        celda(e.edadPromedio === null ? -1 : e.edadPromedio, e.edadPromedio === null ? "—" : Math.round(e.edadPromedio) + " d") + '</tr>';
    }).join("");
    dtRegistry[sel] = $(sel).DataTable(Object.assign({ language: DT_LANG_ES }, { paging: true, pageLength: 15, order: [[1, "desc"]], dom: "frtipB", autoWidth: false,
      buttons: DT_BUTTONS.map(function (b) { return Object.assign({}, b, { title: "Responsables - " + rg.texto }); }) }));
    renderComparativaResponsables(evals);
  }

  /* Gráficos por persona del período (las mismas cifras de la tabla), hasta 12 personas cada uno:
     casos gestionados, ANS de lo atendido, carga de hoy y mediana de atención. */
  const RESP_TOP = 12, RESP_MIN_MEDIANA = 5;
  const COLORES_CANAL = ["#8C0F13", "#4A6B8C", "#D9A441", "#6B4E8C", "#2a7a3b", "#B5654A", "#4A0608", "#9C8C7E"];
  function colorCanal(canal) {
    if (!STATE._ordenCanal) {
      const n = {}; STATE.rawCasos.forEach(function (r) { const k = r.tipo_registro && r.tipo_registro !== "N/A" ? r.tipo_registro : "Sin canal"; n[k] = (n[k] || 0) + 1; });
      STATE._ordenCanal = Object.keys(n).sort(function (a, b) { return n[b] - n[a]; });
    }
    const i = STATE._ordenCanal.indexOf(canal);
    return i >= 0 && i < COLORES_CANAL.length ? COLORES_CANAL[i] : "#D9CFC6";
  }
  function alturaBarras(canvasId, n) {
    const cv = document.getElementById(canvasId);
    if (cv && cv.parentElement) cv.parentElement.style.height = Math.max(150, n * 26 + 70) + "px";
  }
  function renderGraficosResp(evals) {
    const top = function (fn, filtro) {
      return evals.filter(filtro || function (e) { return fn(e) > 0; }).sort(function (a, b) { return fn(b) - fn(a); }).slice(0, RESP_TOP);
    };
    // Primer nombre y primer apellido ("Nombre1 Nombre2 Apellido1 Apellido2"); el tooltip no cambia el nombre.
    const corto = function (e) { const t = e.nombre.split(/\s+/); return t.length >= 4 ? t[0] + " " + t[2] : t.slice(0, 2).join(" "); };
    const apilado = function () { return Object.assign(stackedBarOpts(), { indexAxis: "y",
      scales: { x: { stacked: true, beginAtZero: true, grid: gridOpts(), ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } } }); };
    const nota = function (id, lista, total) {
      const el = document.getElementById(id); if (el) el.textContent = lista.length < total ? "las " + lista.length + " de más valor" : "";
    };

    const g = top(function (e) { return e.gestionados; });
    alturaBarras("chartRespGestionados", g.length);
    renderChart("chartRespGestionados", "bar", { labels: g.map(corto), datasets: [
      { label: "Registrados (autor)", data: g.map(function (e) { return e.registrados; }), backgroundColor: "#8C0F13" },
      { label: "Otros gestionados (atendidos o modificados)", data: g.map(function (e) { return e.gestionados - Math.min(e.registrados, e.gestionados); }), backgroundColor: "#4A6B8C" }
    ] }, apilado());
    nota("respNotaGestionados", g, evals.filter(function (e) { return e.gestionados > 0; }).length);

    const a = top(function (e) { return e.ansCumplido + e.ansIncumplido; });
    alturaBarras("chartRespAns", a.length);
    renderChart("chartRespAns", "bar", { labels: a.map(corto), datasets: [
      { label: "Cumplido", data: a.map(function (e) { return e.ansCumplido; }), backgroundColor: ANS_REAL_COLORS.Cumplido },
      { label: "Incumplido", data: a.map(function (e) { return e.ansIncumplido; }), backgroundColor: ANS_REAL_COLORS.Incumplido }
    ] }, apilado());

    const c = top(function (e) { return e.abiertos; });
    alturaBarras("chartRespCarga", c.length);
    renderChart("chartRespCarga", "bar", { labels: c.map(corto), datasets: [
      { label: "Vencidos", data: c.map(function (e) { return e.vencidosSinAtender; }), backgroundColor: "#C0151A" },
      { label: "Críticos", data: c.map(function (e) { return e.criticos; }), backgroundColor: "#D9A441" },
      { label: "Al día", data: c.map(function (e) { return e.abiertos - e.vencidosSinAtender - e.criticos; }), backgroundColor: "#9C8C7E" }
    ] }, apilado());

    // Canal de registro de los casos gestionados: los 5 canales con más casos en la vista y "Otros".
    // El color sigue al canal (orden por frecuencia en todos los casos), no al puesto en el filtro.
    const totCanal = {};
    g.forEach(function (e) { Object.keys(e.canales).forEach(function (k) { totCanal[k] = (totCanal[k] || 0) + e.canales[k]; }); });
    const canales = Object.keys(totCanal).sort(function (x, y) { return totCanal[y] - totCanal[x]; });
    const mostrar = canales.slice(0, 5), otros = canales.slice(5);
    alturaBarras("chartRespCanal", g.length);
    renderChart("chartRespCanal", "bar", { labels: g.map(corto), datasets: mostrar.map(function (k) {
      return { label: k, data: g.map(function (e) { return e.canales[k] || 0; }), backgroundColor: colorCanal(k) };
    }).concat(otros.length ? [{ label: "Otros (" + otros.join(", ") + ")", data: g.map(function (e) { return otros.reduce(function (s, k) { return s + (e.canales[k] || 0); }, 0); }), backgroundColor: "#D9CFC6" }] : []) }, apilado());

    // Mediana en días, solo con al menos RESP_MIN_MEDIANA atenciones (con 1 o 2 casos la mediana no es representativa).
    const m = top(function (e) { return e.horasMediana; }, function (e) { return e.horasMediana !== null && e.horas.length >= RESP_MIN_MEDIANA; });
    alturaBarras("chartRespMediana", m.length);
    renderChart("chartRespMediana", "bar", { labels: m.map(corto), datasets: [
      { label: "Mediana de atención (días)", data: m.map(function (e) { return Math.round(e.horasMediana / 24 * 10) / 10; }), backgroundColor: "#4A6B8C", sufijo: " d" }
    ] }, horizontalBarOpts({ plugins: { legend: { display: false }, pctLabels: { modo: "valor" },
      tooltip: { callbacks: { label: function (x) { return "Mediana: " + fmtHoras(m[x.dataIndex].horasMediana) + " (" + m[x.dataIndex].horas.length + " casos)"; } } } } }));
  }

  function renderResponsablesContent() {
    const rg = rangoGestion();
    wireControlesPeriodo();
    const evalDe = {};
    // Se muestra quien tiene algo en el período o carga hoy; "Solo con gestión en el período",
    // solo quienes tienen actividad. Con "Solo asesores del CAE", todos los asesores vigentes.
    const evals = personasResp(rg).map(function (nm) { return (evalDe[nm] = evaluarPersona(nm, rg)); })
      .filter(function (e) {
        if (_respSoloDia) return e.actividad > 0;
        return _respSoloAsesores || e.actividad > 0 || e.asignados > 0 || e.abiertos > 0 || e.cerrados > 0 || e.tareasPendientes > 0;
      })
      .sort(function (a, b) { return (b.gestionados - a.gestionados) || (b.abiertos - a.abiertos); });
    renderEvaluacion(evals, rg);

    $("#tableRespEval tbody").off("click.resp").on("click.resp", "tr.resp-row", function (ev) {
      const nombre = $(this).attr("data-resp");
      if (!nombre || !evalDe[nombre]) return;
      // Clic en una cifra (registrados, modificaciones, tareas…): abre "Detalle de la evaluación" filtrado.
      const td = ev.target.closest ? ev.target.closest("td.resp-ver") : null;
      if (td) { _respEvalIndicador = td.getAttribute("data-ind") || ""; _respDetalleTab = "evaluacion"; }
      else if (nombre !== _respDetalleActual) _respEvalIndicador = "";
      _respDetalleActual = nombre; renderResponsableDetalle(evalDe[nombre]);
      const p = document.getElementById("panelRespDetalle"); if (td && p) p.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    const closeBtn = document.getElementById("btnCerrarRespDetalle");
    if (closeBtn && !closeBtn._wired) { closeBtn._wired = true; closeBtn.addEventListener("click", function () { const p = document.getElementById("panelRespDetalle"); if (p) p.style.display = "none"; _respDetalleActual = null; }); }
    if (_respDetalleActual && evalDe[_respDetalleActual]) renderResponsableDetalle(evalDe[_respDetalleActual]);
    else { const p = document.getElementById("panelRespDetalle"); if (p) p.style.display = "none"; }
  }

  /* ---------- Series semanales (tendencia del responsable y comparativa) ----------
     Mismas reglas que evaluarPersona(), pero por semana (lunes a domingo) y en una sola
     pasada por los datos para todas las personas pedidas. */
  const _lunesDe = {};
  function lunesDe(fecha) {
    const s = (fechaValida(fecha) || "").slice(0, 10); if (!s) return null;
    if (_lunesDe[s] === undefined) {
      const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      _lunesDe[s] = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }
    return _lunesDe[s];
  }
  // { semanas: ["2026-09-07", …], por: { nombre: { registrados:{sem:n}, desarrollados, gestionados, tareas, cumplidos, atendidosAns } } }
  function seriesSemanales(nombres) {
    const idx = {}, por = {};
    nombres.forEach(function (nm) {
      idx[normalizeName(nm)] = nm;
      por[nm] = { registrados: {}, asignados: {}, desarrollados: {}, gestionados: {}, modificaciones: {}, tareas: {}, cumplidos: {}, atendidosAns: {} };
    });
    const suma = function (obj, sem) { if (sem) obj[sem] = (obj[sem] || 0) + 1; };
    let min = null;
    const verSem = function (sem) { if (sem && (!min || sem < min)) min = sem; };
    // Gestionados: cada caso cuenta una vez por persona y semana (mismas reglas que evaluarPersona).
    const vistos = {};
    const gestionado = function (nm, sem, llave) {
      const k = nm + "|" + sem + "|" + llave;
      if (sem && !vistos[k]) { vistos[k] = true; suma(por[nm].gestionados, sem); }
    };
    STATE.rawCasos.forEach(function (r) {
      if (!pasaFiltroCasoResp(r)) return;
      const autor = idx[autorNorm(r)], resp = idx[nombreNorm(r)];
      if (!autor && !resp) return;
      if (autor) { const s = lunesDe(r.fecha_registro); suma(por[autor].registrados, s); verSem(s); gestionado(autor, s, r.llave); }
      if (resp) {
        if (resp !== autor) suma(por[resp].asignados, lunesDe(r.fecha_registro));
        const sa = lunesDe(r.fecha_atencion_real);  // los cierres no cuentan (los hace el sistema)
        if (sa) { suma(por[resp].desarrollados, sa); verSem(sa); gestionado(resp, sa, r.llave); }
        if (sa) {
          const res = ansReal(r);
          if (res === "Cumplido" || res === "Incumplido") { suma(por[resp].atendidosAns, sa); if (res === "Cumplido") suma(por[resp].cumplidos, sa); }
        }
      }
    });
    // Modificaciones reales del historial (sin asignaciones).
    gestionesReales().forEach(function (g) {
      const nm = idx[g.n]; if (!nm) return;
      const r = casoPorLlave(g.llave);
      if (r && !pasaFiltroCasoResp(r)) return;
      const s = lunesDe(g.fecha); suma(por[nm].modificaciones, s); verSem(s); gestionado(nm, s, g.llave);
    });
    STATE.rawTareas.forEach(function (t) {
      const tn = nombreNorm(t); if (!tn || !tareaCuentaResp(t)) return;
      const nm = Object.keys(idx).find(function (n) { return mismaPersona(tn, n); });
      if (nm) { const s = lunesDe(t.fecha_creacion); suma(por[idx[nm]].tareas, s); verSem(s); }
    });
    // Semanas desde la primera con actividad hasta la del fin del período (máx. 2 años).
    const fin = lunesDe(rangoGestion().hasta), semanas = [];
    if (min && fin) {
      const d = new Date(fin + "T00:00:00"), limite = new Date(min + "T00:00:00");
      for (let k = 0; k < 104 && d >= limite; k++) { semanas.unshift(lunesDe(d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"))); d.setDate(d.getDate() - 7); }
    }
    return { semanas: semanas, por: por };
  }
  function valorSemanal(p, indicador, sem) {
    if (indicador === "ans") return p.atendidosAns[sem] ? pct(p.cumplidos[sem] || 0, p.atendidosAns[sem]) : null;
    return p[indicador][sem] || 0;
  }
  // Ancho del lienzo para series semanales con barra de desplazamiento (≈70 px por semana).
  function anchoSemanal(innerId, n) {
    const inner = document.getElementById(innerId); if (!inner) return;
    const wrap = inner.parentElement, pW = wrap ? wrap.clientWidth : 0;
    inner.style.width = Math.max(n * 70, pW || 300) + "px";
    if (wrap) requestAnimationFrame(function () { wrap.scrollLeft = wrap.scrollWidth; });
  }
  // "28 sep – 4 oct": la semana completa (lunes a domingo), para que se vea que incluye hoy.
  const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  function etiquetaSemana(sem) {
    const ini = new Date(sem + "T00:00:00"), fin = new Date(ini); fin.setDate(ini.getDate() + 6);
    const f = function (d) { return d.getDate() + " " + MESES_CORTOS[d.getMonth()]; };
    return f(ini) + " – " + f(fin);
  }

  // Tendencia semanal de una persona: todas las semanas con actividad (con barra de desplazamiento).
  function renderTendenciaResponsable(nombre) {
    const ss = seriesSemanales([nombre]), p = ss.por[nombre], sem = ss.semanas;
    anchoSemanal("respTendInner", sem.length);
    renderChart("chartRespTendencia", "bar", { labels: sem.map(etiquetaSemana), datasets: [
      { label: "Registrados", data: sem.map(function (s) { return valorSemanal(p, "registrados", s); }), backgroundColor: "#8C0F13", borderRadius: 3, yAxisID: "y" },
      { label: "Asignados", data: sem.map(function (s) { return valorSemanal(p, "asignados", s); }), backgroundColor: "#9C8C7E", borderRadius: 3, yAxisID: "y" },
      { label: "Desarrollados", data: sem.map(function (s) { return valorSemanal(p, "desarrollados", s); }), backgroundColor: "#4A6B8C", borderRadius: 3, yAxisID: "y" },
      { label: "Modificaciones", data: sem.map(function (s) { return valorSemanal(p, "modificaciones", s); }), backgroundColor: "#6B4E8C", borderRadius: 3, yAxisID: "y" },
      { label: "Tareas", data: sem.map(function (s) { return valorSemanal(p, "tareas", s); }), backgroundColor: "#D9A441", borderRadius: 3, yAxisID: "y" },
      { type: "line", label: "ANS real %", data: sem.map(function (s) { return valorSemanal(p, "ans", s); }), sufijo: "%",
        borderColor: "#2a7a3b", backgroundColor: "#2a7a3b", yAxisID: "y1", spanGaps: true, tension: 0.3, pointRadius: 3 }
    ] }, {
      maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 11, boxHeight: 11, padding: 14 } }, pctLabels: { modo: "valor" } },
      scales: { x: { grid: { display: false } },
        y: { beginAtZero: true, grid: gridOpts(), ticks: { precision: 0 }, title: { display: true, text: "Casos / tareas" } },
        y1: { position: "right", min: 0, max: 100, grid: { display: false }, ticks: { callback: function (v) { return v + "%"; } }, title: { display: true, text: "ANS real" } } }
    });
  }

  // Comparativa semanal: una línea por persona de la evaluación (máx. 8, las de más actividad).
  const COMPARATIVA_INDICADORES = { gestionados: "Casos gestionados", registrados: "Registrados", asignados: "Asignados", desarrollados: "Desarrollados", modificaciones: "Modificaciones", tareas: "Tareas", ans: "ANS real %" };
  let _respComparativa = "gestionados";
  function renderComparativaResponsables(evals) {
    const btns = document.getElementById("respCompBtns");
    if (btns) btns.querySelectorAll(".tend-btn").forEach(function (b) {
      b.classList.toggle("tend-btn--active", b.getAttribute("data-ind") === _respComparativa);
      if (!b._wired) { b._wired = true; b.addEventListener("click", function () { _respComparativa = this.getAttribute("data-ind"); renderComparativaResponsables(_ultimasEvals); }); }
    });
    _ultimasEvals = evals;
    const personas = evals.slice().sort(function (a, b) { return b.actividad - a.actividad; }).slice(0, 8).map(function (e) { return e.nombre; });
    const nota = document.getElementById("respCompNota");
    if (nota) nota.textContent = evals.length > 8 ? "Se muestran las 8 personas con más actividad en el período; use \"Solo asesores del CAE\" o el filtro de Responsable para elegir." : "";
    const ss = seriesSemanales(personas), sem = ss.semanas, esAns = _respComparativa === "ans";
    anchoSemanal("respCompInner", sem.length);
    renderChart("chartRespComparativa", "line", { labels: sem.map(etiquetaSemana), datasets: personas.map(function (nm, i) {
      const color = COLORES_PERSONAS[i % COLORES_PERSONAS.length];
      return { label: nm, data: sem.map(function (s) { return valorSemanal(ss.por[nm], _respComparativa, s); }), sufijo: esAns ? "%" : "",
        borderColor: color, backgroundColor: color, spanGaps: true, tension: 0.3, pointRadius: 3, fill: false };
    }) }, lineOpts({ scales: { x: { grid: { display: false } },
      y: Object.assign({ beginAtZero: true, grid: gridOpts(), ticks: { precision: 0 } }, esAns ? { max: 100, ticks: { callback: function (v) { return v + "%"; } } } : {}) } }));
  }
  let _ultimasEvals = [];
  // Colores bien distinguibles entre sí para una línea por persona.
  const COLORES_PERSONAS = ["#8C0F13", "#4A6B8C", "#D9A441", "#2a7a3b", "#6B4E8C", "#B5654A", "#4A0608", "#9C8C7E"];

  // Detalle de la evaluación: cada caso o tarea que cuenta en los indicadores del período y por qué.
  // Sale de evaluarPersona() con las mismas reglas que los números (para revisar contra Aranda).
  const ORDEN_INDICADOR = ["Registrado", "Asignado", "Desarrollado", "Modificación", "Cerrado fuera de ANS", "Tarea"];
  let _respEvalIndicador = "";  // "" = todos; si no, solo las filas de ese indicador
  let _respTareasAlcance = "periodo";  // pestaña Tareas del detalle: "periodo" | "todas"
  // Casilla "Incluir llamadas fallidas" repetida en el detalle; es la misma opción del panel de arriba.
  function checkFallidasHTML(n) {
    return '<label class="resp-dia-solo resp-fallidas-check" title="Tareas con causa “Llamadas fallidas”"><input type="checkbox"' + (_respConFallidas ? " checked" : "") +
      '> Incluir llamadas fallidas <span class="resp-eval-n">' + (n || 0) + '</span></label>';
  }
  function wireCheckFallidas(cont) {
    const c = cont.querySelector(".resp-fallidas-check input"); if (!c) return;
    c.addEventListener("change", function () { _respConFallidas = this.checked; renderResponsablesContent(); });
  }
  function renderDetalleEvaluacion(nombre) {
    const rg = rangoGestion(), todas = [];
    const ev = evaluarPersona(nombre, rg, todas);
    todas.sort(function (a, b) { return (ORDEN_INDICADOR.indexOf(a.indicador) - ORDEN_INDICADOR.indexOf(b.indicador)) || String(a.fecha).localeCompare(String(b.fecha)); });
    // Botones por indicador con su conteo, para no tener que pasar páginas buscando (p. ej. las modificaciones).
    const conteo = {}; todas.forEach(function (f) { conteo[f.indicador] = (conteo[f.indicador] || 0) + 1; });
    const filas = _respEvalIndicador ? todas.filter(function (f) { return f.indicador === _respEvalIndicador; }) : todas;
    const btns = document.getElementById("respEvalIndicadores");
    if (btns) {
      btns.innerHTML = [""].concat(ORDEN_INDICADOR).map(function (ind) {
        const n = ind ? (conteo[ind] || 0) : todas.length;
        return '<button class="tend-btn' + (ind === _respEvalIndicador ? ' tend-btn--active' : '') + '" data-ind="' + esc(ind) + '"' + (n || !ind || ind === _respEvalIndicador ? '' : ' disabled') + '>' +
          esc(ind ? (ind === "Modificación" ? "Modificaciones" : ind === "Tarea" ? "Tareas" : ind === "Cerrado fuera de ANS" ? ind : ind + "s") : "Todos") + ' <span class="resp-eval-n">' + n + '</span></button>';
      }).join("") + checkFallidasHTML(ev.tareasFallidas);
      btns.querySelectorAll("button").forEach(function (b) {
        b.addEventListener("click", function () { _respEvalIndicador = this.getAttribute("data-ind") || ""; renderDetalleEvaluacion(nombre); });
      });
      wireCheckFallidas(btns);
    }
    const res = document.getElementById("respEvalDetalleResumen");
    if (res) res.innerHTML = "<strong>" + esc(nombre) + "</strong> · " + esc(rg.texto) + " · " +
      ev.registrados + " registrados · " + ev.asignados + " asignados · " + ev.desarrollados + " desarrollados · " +
      (ev.modificados === null ? "modificaciones: sin historial para este período" : ev.modificados + " modificaciones") + " · " + ev.tareas + " tareas · " +
      ev.fueraAns + " cerrados fuera de ANS (de " + ev.cerrados + " cerrados) · " +
      "<strong>" + ev.gestionados + " casos gestionados</strong> (casos distintos marcados “Sí”; un caso puede aparecer en varias filas). " +
      "Crédito al responsable actual del caso; modificaciones según el historial de sincronizaciones" + (historialDesde() ? " (desde " + esc(historialDesde()) + ")" : "") + ".";
    const sel = "#tableRespEvalDetalle";
    if (dtRegistry[sel]) { try { dtRegistry[sel].destroy(); } catch (e) {} delete dtRegistry[sel]; }
    const txt = function (d) { return esc(d); };
    dtRegistry[sel] = $(sel).DataTable({
      language: DT_LANG_ES, data: filas, deferRender: true,
      columns: [
        { data: "indicador", render: txt }, { data: "caso", render: txt }, { data: "fecha", render: txt }, { data: "detalle", render: txt },
        { data: null, render: function (d, type, f) { return f.gestiona ? "Sí" : "No"; } },
        { data: "estado", render: txt },
        { data: null, render: function (d, type, f) { return f.n1 ? (type === "display" ? nivel1ChipHTML(f.n1) : f.n1) : ""; } },
        { data: "categoria", render: txt }
      ],
      columnDefs: [{ targets: "_all", defaultContent: "" }],
      paging: true, pageLength: 15, order: [], dom: "frtipB",
      buttons: DT_BUTTONS.map(function (b) { return Object.assign({}, b, { title: "Evaluación " + nombre + " - " + rg.texto }); })
    });
  }

  // Detalle de una persona: los mismos números de su fila en la tabla (período + carga hoy).
  function renderResponsableDetalle(ev) {
    if (!ev) return;
    const d = ev, rg = rangoGestion();
    const panel = document.getElementById("panelRespDetalle"); if (panel) panel.style.display = "";
    const nameEl = document.getElementById("respDetalleNombre"); if (nameEl) nameEl.innerHTML = '<i class="bi bi-person-circle"></i> ' + esc(d.nombre);

    const kpiGrid = document.getElementById("kpiRespDetalle");
    if (kpiGrid) kpiGrid.innerHTML =
      kpi("Casos gestionados", ev.gestionados, "info", "bi-calendar-check", rg.texto + " · " + ev.clientes + " clientes · " + ev.registrados + " registrados · " + ev.asignados + " asignados · " +
        ev.desarrollados + " desarrollados · " + (ev.modificados === null ? "—" : ev.modificados) + " modificaciones") +
      kpi("Tareas", ev.tareas, "info", "bi-list-check", "creadas en el período · " + ev.tareasPendientes + " pendientes hoy") +
      kpi("ANS cumplido", ev.ansPct === null ? "—" : ev.ansPct + "%", "sla", "bi-stopwatch", (ev.ansCumplido + ev.ansIncumplido) + " atendidos en el período") +
      kpi("Mediana de atención", fmtHoras(ev.horasMediana), "normal", "bi-clock-history", "registro → atención real") +
      kpi("Cerrados fuera de ANS", ev.fueraAns, "vencido", "bi-archive", "de " + ev.cerrados + " cerrados en el período") +
      kpi("Abiertos hoy", ev.abiertos, "info", "bi-folder2-open", ev.edadPromedio === null ? "" : "antigüedad promedio " + Math.round(ev.edadPromedio) + " d") +
      kpi("Vencidos abiertos", ev.vencidosSinAtender, "vencido", "bi-x-octagon", "hoy") +
      kpi("Críticos abiertos", ev.criticos, "critico", "bi-exclamation-triangle", "hoy");
    renderChart("chartRespCategorias", "bar", toChartDataBar(ev.categorias, "#8C0F13", 8), horizontalBarOpts());
    renderTendenciaResponsable(d.nombre);
    renderDetalleEvaluacion(d.nombre);

    // Sub-pestañas Casos / Tareas dentro del detalle
    const tabsEl = document.getElementById("respDetalleTabs");
    if (tabsEl && !tabsEl._wired) {
      tabsEl._wired = true;
      tabsEl.querySelectorAll(".resp-tab-btn").forEach(function (btn) {
        btn.addEventListener("click", function () {
          _respDetalleTab = this.getAttribute("data-tab");
          tabsEl.querySelectorAll(".resp-tab-btn").forEach(function (b) { b.classList.toggle("is-active", b === btn); });
          document.querySelectorAll(".resp-subview").forEach(function (sv) { sv.classList.toggle("is-active", sv.id === "respSub-" + _respDetalleTab); });
        });
      });
    }
    if (tabsEl) tabsEl.querySelectorAll(".resp-tab-btn").forEach(function (b) { b.classList.toggle("is-active", b.getAttribute("data-tab") === _respDetalleTab); });
    document.querySelectorAll(".resp-subview").forEach(function (sv) { sv.classList.toggle("is-active", sv.id === "respSub-" + _respDetalleTab); });

    const casosResp = STATE.rawCasos.filter(function (r) { return nombreNorm(r) === normalizeName(d.nombre) && esAbierto(r) && pasaFiltroCasoResp(r); })
      .sort(function (a, b) { return effectiveProgreso(b) - effectiveProgreso(a); });
    const selCasos = "#tableRespCasos";
    if (dtRegistry[selCasos]) { try { dtRegistry[selCasos].destroy(); } catch (e) {} delete dtRegistry[selCasos]; }
    const tbodyCasos = document.querySelector(selCasos + " tbody");
    if (tbodyCasos) tbodyCasos.innerHTML = casosResp.map(function (r) { return buildCaseRow(r, true); }).join("");
    dtRegistry[selCasos] = $(selCasos).DataTable(Object.assign({ language: DT_LANG_ES }, { paging: true, pageLength: 10, order: [], dom: "frtip" }));

    // Tareas: por defecto solo las creadas en el período elegido (día, semana, mes o rango); "Todas" muestra el histórico.
    const todasTareas = STATE.rawTareas.filter(function (t) { return namesMatch(t.responsable, d.nombre) && tareaCuentaResp(t); });
    const delPeriodo = todasTareas.filter(function (t) { return enRango(t.fecha_creacion, rg); });
    const tareasResp = (_respTareasAlcance === "periodo" ? delPeriodo : todasTareas)
      .slice().sort(function (a, b) { return (b.fecha_creacion || "").localeCompare(a.fecha_creacion || ""); });
    const alcBtns = document.getElementById("respTareasAlcance");
    if (alcBtns) {
      alcBtns.innerHTML = '<button class="tend-btn' + (_respTareasAlcance === "periodo" ? " tend-btn--active" : "") + '" data-alc="periodo">Del período: ' + esc(rg.texto) + ' <span class="resp-eval-n">' + delPeriodo.length + '</span></button>' +
        '<button class="tend-btn' + (_respTareasAlcance === "todas" ? " tend-btn--active" : "") + '" data-alc="todas">Todas <span class="resp-eval-n">' + todasTareas.length + '</span></button>' +
        checkFallidasHTML(STATE.rawTareas.filter(function (t) {
          return esLlamadaFallida(t) && namesMatch(t.responsable, d.nombre) && (_respTareasAlcance !== "periodo" || enRango(t.fecha_creacion, rg));
        }).length);
      alcBtns.querySelectorAll("button").forEach(function (b) {
        b.addEventListener("click", function () { _respTareasAlcance = this.getAttribute("data-alc"); renderResponsableDetalle(ev); });
      });
      wireCheckFallidas(alcBtns);
    }
    const selTareasResp = "#tableRespTareas";
    if (dtRegistry[selTareasResp]) { try { dtRegistry[selTareasResp].destroy(); } catch (e) {} delete dtRegistry[selTareasResp]; }
    const tbodyT = document.querySelector(selTareasResp + " tbody");
    if (tbodyT) tbodyT.innerHTML = tareasResp.map(function (t) {
      return ('<tr><td>' + esc(t.fecha_creacion) + '</td><td>' + esc(t.asunto) + '</td><td>' + esc(t.estado) + '</td><td>' + esc(t.linea_atencion) + '</td><td>' + esc(t.causa) + '</td></tr>');
    }).join("");
    dtRegistry[selTareasResp] = $(selTareasResp).DataTable(Object.assign({ language: DT_LANG_ES }, { paging: true, pageLength: 10, order: [], dom: "frtip" }));

    if (panel && typeof panel.scrollIntoView === "function") panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /* ---------------------- COMPARATIVA POR GRUPOS ---------------------- */

  function filtrarCasosGrupos() {
    return STATE.rawCasos.filter(function (r) {
      if (GRUPO_FILTER.grupo.length && GRUPO_FILTER.grupo.indexOf(r.grupo_responsable) === -1) return false;
      if (GRUPO_FILTER.nivel1.length && GRUPO_FILTER.nivel1.indexOf(nivel1Effective(r)) === -1) return false;
      if (!pasaPerfilCaso(GRUPO_FILTER, r)) return false;
      if (GRUPO_FILTER.fechaDesde && (r.fecha_registro || "") < GRUPO_FILTER.fechaDesde) return false;
      if (GRUPO_FILTER.fechaHasta && (r.fecha_registro || "") > GRUPO_FILTER.fechaHasta) return false;
      return true;
    });
  }
  function computeGrupoStats(filtered) {
    const byGrupo = {};
    filtered.forEach(function (r) {
      const g = r.grupo_responsable || "Sin grupo";
      if (!byGrupo[g]) byGrupo[g] = { grupo: g, total: 0, abiertos: 0, vencidosAbiertos: 0, criticosAbiertos: 0, vencidosCerrados: 0,
        ansReal: contadorAnsReal(), sumTiempo: 0, responsables: {} };
      const d = byGrupo[g];
      d.total++;
      d.sumTiempo += (r.tiempo_transcurrido_dias || 0);
      d.responsables[r.responsable || "Sin asignar"] = true;
      // Igual que en Responsables: vencidos abiertos (según Progreso actual) y
      // vencidos cerrados (cerrados Incumplidos según la Condición real de ANS).
      const res = ansReal(r);
      d.ansReal[res]++;
      if (esAbierto(r)) {
        d.abiertos++;
        const cls = clasifAbierto(r);  // vencido por Progreso o por fecha
        if (cls === "Vencido") d.vencidosAbiertos++; else if (cls === "Critico") d.criticosAbiertos++;
      } else if (esCerrado(r) && res === "Incumplido") d.vencidosCerrados++;
    });
    Object.keys(byGrupo).forEach(function (g) {
      const d = byGrupo[g];
      d.avgTiempo = d.total ? d.sumTiempo / d.total : 0;  // días; se muestra con fmtDuracion
      // % fuera de ANS (Condición real) sobre los casos con resultado (sin "En plazo" ni "Sin dato").
      const conResultado = d.ansReal["Cumplido"] + d.ansReal["Incumplido"] + d.ansReal["Vencido sin atender"];
      d.pctVencidos = pct(d.ansReal["Incumplido"] + d.ansReal["Vencido sin atender"], conResultado);
      d.nResponsables = Object.keys(d.responsables).length;
    });
    return byGrupo;
  }

  function populateGrupoFilterBar() {
    const bar = document.getElementById("gruposFilterBar"); if (!bar) return;
    const grupoSet = new Set();
    STATE.rawCasos.forEach(function (r) { if (r.grupo_responsable) grupoSet.add(r.grupo_responsable); });
    const dropsHtml = buildMsDropHTML("grupo", "Grupo", "bi-building", Array.from(grupoSet).sort(), GRUPO_FILTER) +
      buildMsDropHTML("nivel1", "Tipo de servicio", "bi-diagram-2", catsPresentes(), GRUPO_FILTER) + dropsPerfil(GRUPO_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="gruposFilterDrops">' + dropsHtml + '</div>' +
      '<div class="gfb-dates"><div class="filter-group"><label for="gruposFechaDesde">Desde</label>' +
      '<input type="date" id="gruposFechaDesde" class="filter-select filter-select--sm"' + (GRUPO_FILTER.fechaDesde ? ' value="' + GRUPO_FILTER.fechaDesde + '"' : '') + '></div>' +
      '<div class="filter-group"><label for="gruposFechaHasta">Hasta</label>' +
      '<input type="date" id="gruposFechaHasta" class="filter-select filter-select--sm"' + (GRUPO_FILTER.fechaHasta ? ' value="' + GRUPO_FILTER.fechaHasta + '"' : '') + '></div></div>' +
      '<button class="gfb-clear" id="gruposFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    wireFilterBar("gruposFilterBar", "gruposFilterDrops", GRUPO_FILTER, function () { renderGruposContent(); }, ["gruposFechaDesde", "gruposFechaHasta"]);
    const clearBtn = document.getElementById("gruposFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      GRUPO_FILTER.grupo = []; GRUPO_FILTER.nivel1 = []; GRUPO_FILTER.nivelEstudio = []; GRUPO_FILTER.periodicidad = []; GRUPO_FILTER.planEstudio = []; GRUPO_FILTER.fechaDesde = ""; GRUPO_FILTER.fechaHasta = "";
      populateGrupoFilterBar(); renderGruposContent();
    });
  }

  function renderGrupos() { populateGrupoFilterBar(); renderGruposContent(); }

  function renderGruposContent() {
    const filtrados = filtrarCasosGrupos();
    const byGrupo = computeGrupoStats(filtrados);
    renderNivelAtencionChart("chartGruposNivelAtencion", filtrados);
    const grupos = Object.values(byGrupo).sort(function (a, b) { return b.total - a.total; });

    const kpiGrid = document.getElementById("kpiGruposGrid");
    if (kpiGrid) {
      const top = function (campo) { return grupos.reduce(function (m, g) { return g[campo] > m[campo] ? g : m; }, { grupo: "—", vencidosAbiertos: 0, vencidosCerrados: 0 }); };
      const topAb = top("vencidosAbiertos"), topCe = top("vencidosCerrados");
      kpiGrid.innerHTML =
        kpi("Grupos en la vista", grupos.length, "info", "bi-building", "según filtros aplicados") +
        kpi("Más vencidos abiertos", topAb.grupo, "vencido", "bi-x-octagon", topAb.vencidosAbiertos + " vencidos abiertos") +
        kpi("Más vencidos cerrados", topCe.grupo, "vencido", "bi-archive", topCe.vencidosCerrados + " cerrados fuera del ANS") +
        kpi("Total de casos", grupos.reduce(function (s, g) { return s + g.total; }, 0), "info", "bi-collection", "en los grupos filtrados");
    }

    const selG = "#tableGrupos";
    if (dtRegistry[selG]) { try { dtRegistry[selG].destroy(); } catch (e) {} delete dtRegistry[selG]; }
    const tbody = document.querySelector(selG + " tbody");
    if (tbody) {
      tbody.innerHTML = grupos.map(function (g) {
        const rowCls = g.vencidosAbiertos > 0 ? "row--vencido" : (g.criticosAbiertos > 0 ? "row--critico" : "");
        return ('<tr class="' + rowCls + '">' +
          '<td><strong>' + esc(g.grupo) + '</strong></td>' +
          '<td data-order="' + g.total + '">' + g.total.toLocaleString("es-CO") + '</td>' +
          '<td data-order="' + g.abiertos + '">' + g.abiertos + '</td>' +
          '<td data-order="' + g.vencidosAbiertos + '">' + g.vencidosAbiertos + '</td>' +
          '<td data-order="' + g.criticosAbiertos + '">' + g.criticosAbiertos + '</td>' +
          '<td data-order="' + g.vencidosCerrados + '">' + g.vencidosCerrados + '</td>' +
          '<td data-order="' + g.pctVencidos + '">' + g.pctVencidos + '%</td>' +
          '<td data-order="' + g.avgTiempo + '">' + fmtDuracion(g.avgTiempo) + '</td>' +
          '<td data-order="' + g.nResponsables + '">' + g.nResponsables + '</td></tr>');
      }).join("");
    }
    dtRegistry[selG] = $(selG).DataTable(Object.assign({ language: DT_LANG_ES }, { paging: true, pageLength: 15, order: [[1, "desc"]], dom: "frtipB", buttons: DT_BUTTONS }));

    // Resultado de ANS de todos los casos (abiertos y cerrados) de los 10 grupos con más casos.
    const top10 = grupos.slice(0, 10);
    const etiquetas = top10.map(function (g) { return g.grupo; });
    renderChart("chartGruposStack", "bar", { labels: etiquetas, datasets: datasetsAnsReal(etiquetas, function (n, i) { return top10[i].ansReal; }) }, stackedBarOpts());
  }


  /* ---------------------- METAS Y PROGRESO (Notion · TAREAS CAE) ---------------------- */
  // Datos: data/metas.json, que arma el pipeline desde Notion (Proyectos, Tareas y
  // Sub tareas). Progreso como en Notion: proyecto = % de tareas finalizadas o
  // canceladas; tarea = % de sub tareas listas.

  const METAS_FILTER = { proyecto: [], estado: [], prioridad: [], asignado: [] };
  const PRIORIDAD_ORDEN = { "Urgente": 0, "Alta": 1, "Medio": 2, "Bajo": 3 };
  const ESTADO_PROYECTO_CLASE = { "En curso": "en-curso", "Atrasado": "atrasado", "En espera": "en-espera",
    "No iniciado": "no-iniciado", "Terminado": "terminado", "Perdido": "perdido" };

  function diasHasta(fechaISO) {
    if (!fechaISO) return null;
    return Math.round((new Date(fechaISO.substring(0, 10) + "T00:00:00") - new Date(isoToday() + "T00:00:00")) / DIA_MS);
  }
  // Situación de una tarea según su fecha de vencimiento.
  function situacionTarea(t) {
    if (t.grupo === "completo") return "completa";
    const d = diasHasta(t.vencimiento);
    if (d === null) return "sin_fecha";
    if (d < 0) return "vencida";
    if (d <= 7) return "proxima";
    return "a_tiempo";
  }
  function tareasMetasFiltradas() {
    const f = METAS_FILTER;
    return (STATE.metas ? STATE.metas.tareas : []).filter(function (t) {
      if (f.proyecto.length && f.proyecto.indexOf(t.proyecto) === -1) return false;
      if (f.estado.length && f.estado.indexOf(t.estado) === -1) return false;
      if (f.prioridad.length && f.prioridad.indexOf(t.prioridad) === -1) return false;
      if (f.asignado.length && !t.asignados.some(function (a) { return f.asignado.indexOf(a) !== -1; })) return false;
      return true;
    });
  }

  const SUB_CLASE = { completo: "listo", en_curso: "en-curso", pendiente: "pendiente" };
  function subtareasHTML(tareaId) {
    const subs = (STATE.metas ? STATE.metas.subtareas : []).filter(function (s) { return s.tareas.indexOf(tareaId) !== -1; })
      .sort(function (a, b) { return ({ completo: 2, en_curso: 0, pendiente: 1 })[a.grupo] - ({ completo: 2, en_curso: 0, pendiente: 1 })[b.grupo]; });
    if (!subs.length) return '<div class="subs-lista">Sin sub tareas</div>';
    return '<div class="subs-lista">' + subs.map(function (s) {
      return '<div class="subs-item"><i class="bi ' + (s.grupo === "completo" ? "bi-check-circle-fill" : "bi-circle") + '"></i>' +
        '<span class="subs-nombre">' + esc(s.nombre) + '</span>' +
        '<span class="subs-estado subs-estado--' + SUB_CLASE[s.grupo] + '">' + esc(s.estado) + '</span>' +
        '<span class="subs-fecha">' + (s.fecha ? esc(s.fecha) : "Sin fecha") + '</span></div>';
    }).join("") + '</div>';
  }

  function populateMetasFilterBar() {
    const bar = document.getElementById("metasFilterBar"); if (!bar || !STATE.metas) return;
    const tareas = STATE.metas.tareas;
    const uniq = function (arr) { return Array.from(new Set(arr.filter(Boolean))).sort(); };
    const dropsHtml =
      buildMsDropHTML("proyecto", "Proyecto", "bi-kanban", uniq(tareas.map(function (t) { return t.proyecto; })), METAS_FILTER) +
      buildMsDropHTML("estado", "Estado", "bi-circle-half", uniq(tareas.map(function (t) { return t.estado; })), METAS_FILTER) +
      buildMsDropHTML("prioridad", "Prioridad", "bi-flag", uniq(tareas.map(function (t) { return t.prioridad; })), METAS_FILTER) +
      buildMsDropHTML("asignado", "Asignada a", "bi-person", uniq([].concat.apply([], tareas.map(function (t) { return t.asignados; }))), METAS_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="metasFilterDrops">' + dropsHtml + '</div>' +
      '<button class="gfb-clear" id="metasFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    wireFilterBar("metasFilterBar", "metasFilterDrops", METAS_FILTER, function () { renderMetasContent(); }, []);
    const clearBtn = document.getElementById("metasFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      Object.keys(METAS_FILTER).forEach(function (k) { METAS_FILTER[k] = []; });
      populateMetasFilterBar(); renderMetasContent();
    });
  }

  function renderMetas() {
    const vacio = document.getElementById("metasSinDatos"), contenido = document.getElementById("metasContenido");
    if (!STATE.metas) {
      if (vacio) vacio.style.display = ""; if (contenido) contenido.style.display = "none";
      return;
    }
    if (vacio) vacio.style.display = "none"; if (contenido) contenido.style.display = "";
    const fuente = document.getElementById("metasFuente");
    if (fuente) {
      const g = STATE.metas.generado_en ? new Date(STATE.metas.generado_en) : null;
      fuente.innerHTML = 'Fuente: <a href="' + esc(STATE.metas.fuente_url) + '" target="_blank" rel="noopener">' + esc(STATE.metas.fuente) +
        ' <i class="bi bi-box-arrow-up-right"></i></a>' + (g ? ' · actualizado ' + g.toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" }) : '');
    }
    populateMetasFilterBar();
    renderMetasContent();
  }

  function renderMetasContent() {
    const m = STATE.metas; if (!m) return;
    const tareas = tareasMetasFiltradas();
    const idsTareas = {}; tareas.forEach(function (t) { idsTareas[t.id] = true; });
    const completas = tareas.filter(function (t) { return t.grupo === "completo"; }).length;
    const activas = tareas.filter(function (t) { return t.grupo !== "completo"; });
    const vencidas = activas.filter(function (t) { return situacionTarea(t) === "vencida"; });
    const proximas = activas.filter(function (t) { return situacionTarea(t) === "proxima"; });
    const subs = m.subtareas.filter(function (s) { return s.tareas.some(function (id) { return idsTareas[id]; }); });
    const subsListas = subs.filter(function (s) { return s.grupo === "completo"; }).length;
    const proyEnCurso = m.proyectos.filter(function (p) { return p.grupo === "en_curso"; }).length;
    const proyTerminados = m.proyectos.filter(function (p) { return p.grupo === "completo"; }).length;

    const grid = document.getElementById("kpiMetasGrid");
    if (grid) grid.innerHTML =
      kpi("Avance general", pct(completas, tareas.length) + "%", "sla", "bi-bullseye", completas + " de " + tareas.length + " tareas finalizadas") +
      kpi("Proyectos", m.proyectos.length, "info", "bi-kanban", proyEnCurso + " en curso · " + proyTerminados + " terminados") +
      kpi("Tareas activas", activas.length, "info", "bi-list-task", "no finalizadas") +
      kpi("Tareas vencidas", vencidas.length, "vencido", "bi-calendar-x", "pasó su fecha y no están finalizadas") +
      kpi("Vencen en 7 días", proximas.length, "riesgo", "bi-calendar-event", "tareas activas") +
      kpi("Sub tareas listas", subsListas + " / " + subs.length, "normal", "bi-check2-square", pct(subsListas, subs.length) + "% completadas");

    // Tarjetas de proyecto (con los filtros: proyecto y, si se filtra, solo los que tienen tareas visibles)
    const hayFiltroTareas = METAS_FILTER.estado.length || METAS_FILTER.prioridad.length || METAS_FILTER.asignado.length;
    const proyectos = m.proyectos.filter(function (p) {
      if (METAS_FILTER.proyecto.length && METAS_FILTER.proyecto.indexOf(p.nombre) === -1) return false;
      return !hayFiltroTareas || tareas.some(function (t) { return t.proyecto_id === p.id; });
    }).sort(function (a, b) {
      const orden = { en_curso: 0, pendiente: 1, completo: 2 };
      return (orden[a.grupo] - orden[b.grupo]) || (b.progreso - a.progreso);
    });
    const cards = document.getElementById("metasProyectos");
    if (cards) cards.innerHTML = proyectos.map(function (p) {
      const ts = m.tareas.filter(function (t) { return t.proyecto_id === p.id; });
      const venc = ts.filter(function (t) { return situacionTarea(t) === "vencida"; }).length;
      const clase = ESTADO_PROYECTO_CLASE[p.estado] || "sin-estado";
      const plazo = p.plazo_fin ? '<span><i class="bi bi-calendar3"></i> Plazo ' + esc(p.plazo_fin) + '</span>' : '';
      return '<div class="meta-card">' +
        '<div class="meta-card-top"><span class="meta-estado meta-estado--' + clase + '">' + esc(p.estado) + '</span>' +
        (p.url ? '<a class="meta-link" href="' + esc(p.url) + '" target="_blank" rel="noopener" title="Abrir en Notion"><i class="bi bi-box-arrow-up-right"></i></a>' : '') + '</div>' +
        '<div class="meta-card-nombre">' + esc(p.nombre) + '</div>' +
        '<div class="meta-progreso"><div class="progress-track"><div class="progress-fill progress-fill--meta" style="width:' + Math.max(2, p.progreso) + '%"></div></div>' +
        '<strong>' + p.progreso.toFixed(0) + '%</strong></div>' +
        '<div class="meta-card-meta"><span><i class="bi bi-list-check"></i> ' + p.tareas_completas + ' de ' + p.tareas_total + ' tareas</span>' + plazo +
        (venc ? '<span class="meta-venc"><i class="bi bi-exclamation-triangle"></i> ' + venc + ' vencida' + (venc === 1 ? '' : 's') + '</span>' : '') +
        (p.responsables.length ? '<span><i class="bi bi-person"></i> ' + esc(p.responsables.join(", ")) + '</span>' : '') + '</div></div>';
    }).join("") || '<div class="spotlight-empty">Sin proyectos con los filtros aplicados</div>';

    // Gráficos: tareas por estado y por persona asignada
    renderChart("chartMetasEstado", "doughnut", toChartDataDoughnut(countBy(tareas, "estado"), null, {
      "Finalizado": "#2a7a3b", "Cancelado": "#9C8C7E", "En proceso": "#6B4E8C", "En espera de aprobación": "#D9A441",
      "Solicitado": "#4A6B8C", "No iniciado": "#D9CFC6" }), doughnutOpts());
    const porPersona = {};
    tareas.forEach(function (t) {
      (t.asignados.length ? t.asignados : ["Sin asignar"]).forEach(function (a) {
        if (!porPersona[a]) porPersona[a] = { completas: 0, activas: 0, vencidas: 0 };
        if (t.grupo === "completo") porPersona[a].completas++;
        else if (situacionTarea(t) === "vencida") porPersona[a].vencidas++;
        else porPersona[a].activas++;
      });
    });
    const personas = Object.keys(porPersona).sort();
    renderChart("chartMetasPersona", "bar", { labels: personas, datasets: [
      { label: "Finalizadas", data: personas.map(function (p) { return porPersona[p].completas; }), backgroundColor: "#2a7a3b" },
      { label: "Activas", data: personas.map(function (p) { return porPersona[p].activas; }), backgroundColor: "#6B4E8C" },
      { label: "Vencidas", data: personas.map(function (p) { return porPersona[p].vencidas; }), backgroundColor: "#C0151A" }
    ] }, Object.assign(stackedBarOpts(), { indexAxis: "y", scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true, grid: { display: false } } } }));

    // Tabla de tareas: activas primero, luego por fecha de vencimiento
    const SIT = { vencida: ["Vencida", "vencido"], proxima: ["Vence pronto", "riesgo"], a_tiempo: ["A tiempo", "normal"],
      sin_fecha: ["Sin fecha", ""], completa: ["Finalizada", ""] };
    const sel = "#tableMetasTareas";
    if (dtRegistry[sel]) { try { dtRegistry[sel].destroy(); } catch (e) {} delete dtRegistry[sel]; }
    const tbody = document.querySelector(sel + " tbody");
    if (tbody) tbody.innerHTML = tareas.map(function (t) {
      const sit = situacionTarea(t), s = SIT[sit];
      const d = diasHasta(t.vencimiento);
      const vence = t.vencimiento ? esc(t.vencimiento) + (t.grupo !== "completo" && d !== null ? '<span class="progress-text">' + (d < 0 ? "hace " + (-d) + " días" : d === 0 ? "hoy" : "en " + d + " días") + '</span>' : '') : '—';
      const pill = s[1] ? '<span class="status-pill status-pill--' + s[1] + '">' + s[0] + '</span>' : '<span class="area-chip">' + s[0] + '</span>';
      const orden = (t.grupo === "completo" ? "1" : "0") + (t.vencimiento || "9999-12-31");
      return '<tr class="' + (sit === "vencida" ? "row--vencido" : "") + (t.subtareas_total ? " meta-row--subs" : "") + '" data-tarea="' + esc(t.id) + '">' +
        '<td><strong>' + esc(t.nombre) + '</strong>' + (t.descripcion ? '<span class="progress-text">' + esc(t.descripcion) + '</span>' : '') + '</td>' +
        '<td>' + esc(t.proyecto) + '</td><td>' + esc(t.estado) + '</td>' +
        '<td data-order="' + (PRIORIDAD_ORDEN[t.prioridad] !== undefined ? PRIORIDAD_ORDEN[t.prioridad] : 9) + '">' + esc(t.prioridad) + '</td>' +
        '<td data-order="' + orden + '">' + vence + '</td><td>' + pill + '</td>' +
        '<td>' + esc(t.asignados.join(", ") || "Sin asignar") + '</td>' +
        '<td data-order="' + t.progreso + '">' + (t.subtareas_total ? progressCellHTML(t.progreso, "normal").replace('%</div>', '% · ' + t.subtareas_listas + '/' + t.subtareas_total + '</div>') +
          '<span class="subs-toggle"><i class="bi bi-chevron-down"></i> Ver sub tareas</span>' : '<span class="area-chip">Sin sub tareas</span>') + '</td>' +
        '<td>' + (t.url ? '<a href="' + esc(t.url) + '" target="_blank" rel="noopener" title="Abrir en Notion"><i class="bi bi-box-arrow-up-right"></i></a>' : '') + '</td></tr>';
    }).join("");
    dtRegistry[sel] = $(sel).DataTable({ language: DT_LANG_ES, paging: true, pageLength: 15, order: [[4, "asc"]], dom: "frtipB", buttons: DT_BUTTONS,
      columnDefs: [{ targets: 8, orderable: false }] });
    // Clic en una tarea con sub tareas: despliega la lista (nombre, estado y fecha).
    $(sel + " tbody").off("click.subs").on("click.subs", "tr.meta-row--subs", function (e) {
      if ($(e.target).closest("a").length) return;  // el enlace a Notion no despliega
      const fila = dtRegistry[sel].row(this), id = this.getAttribute("data-tarea");
      if (fila.child.isShown()) { fila.child.hide(); this.classList.remove("is-open"); return; }
      fila.child(subtareasHTML(id), "meta-subs-row").show(); this.classList.add("is-open");
    });
  }

  /* ---------------------- JOURNEY ESTUDIANTES ANTIGUOS (Notion · Cronograma Journey) ----------------------
     Pedido de Natalia, 2026-11-09. Datos: data/journey.json, que arma el pipeline desde la base
     "Cronograma Journey · Estudiantes Antiguos" (correos, llamadas, preparación, recordatorios y
     pausas por periodicidad y nivel). Situación con la fecha de hoy:
       - realizada: estado "Enviado / Realizado";
       - vencida: sin realizar y ya pasó su fecha (la de fin si es un rango);
       - en curso: rango que incluye hoy; hoy: empieza hoy; proxima: empieza en 1-7 días;
       - programada: más adelante. Las pausas (p. ej. Semana Santa) no cuentan como pendientes. */
  const JOURNEY_FILTER = { periodicidad: [], nivel: [], periodo: [], categoria: [], secuencia: [], estado: [] };
  const JOURNEY_COLOR_PERIODICIDAD = { "Semestral": "#8C0F13", "Cuatrimestral": "#D9A441", "Bimestral": "#4A6B8C", "Todas": "#9C8C7E" };
  const JOURNEY_COLOR_ESTADO = { "Pendiente por enviar": "#D9CFC6", "En preparación": "#D9A441", "Listo para enviar": "#4A6B8C", "Enviado / Realizado": "#2a7a3b" };
  const JOURNEY_SIT = { realizada: ["Realizada", ""], vencida: ["Vencida", "vencido"], en_curso: ["En curso", "riesgo"], hoy: ["Hoy", "riesgo"],
    proxima: ["Próxima", "normal"], programada: ["Programada", ""], pausa: ["Pausa", ""] };
  const JOURNEY_ICONO = { "Correo": "bi-envelope", "Llamadas": "bi-telephone", "Preparación": "bi-tools", "Recordatorio": "bi-bell", "Pausa": "bi-pause-circle" };

  function situacionJourney(a) {
    if (a.categoria === "Pausa") return "pausa";
    if (a.grupo === "completo") return "realizada";
    const di = diasHasta(a.inicio), df = diasHasta(a.fin || a.inicio);
    if (di === null) return "programada";
    if (df < 0) return "vencida";
    if (di < 0) return "en_curso";
    if (di === 0) return "hoy";
    if (di <= 7) return "proxima";
    return "programada";
  }
  function journeyFiltradas() {
    const f = JOURNEY_FILTER;
    return (STATE.journey ? STATE.journey.actividades : []).filter(function (a) {
      return Object.keys(f).every(function (k) { return !f[k].length || f[k].indexOf(a[k]) !== -1; });
    });
  }
  function fechaCorta(iso) {
    if (!iso) return "";
    const d = new Date(iso + "T00:00:00");
    return d.getDate() + " " + MESES_CORTOS[d.getMonth()] + " " + d.getFullYear();
  }
  function fechaJourney(a) { return a.fin && a.fin !== a.inicio ? fechaCorta(a.inicio) + " – " + fechaCorta(a.fin) : fechaCorta(a.inicio); }

  /* Línea de tiempo (pedido de Natalia, 2026-11-10): una fila por grupo (secuencia, periodicidad,
     categoría o periodo), los días en horizontal (JT_DIA_PX por día) y cada actividad en su
     fecha: barra si es un rango, rombo si es una fecha. Dentro de un grupo, las que se cruzan van
     en carriles distintos. Las pausas se dibujan como franjas sobre todas las filas. */
  let _journeyAgrupar = "periodicidad";
  const JT_DIA_PX = 18, JT_CARRIL_PX = 26, JT_PUNTO_DIAS = 1, JT_ETIQUETA_PX = 210;  // 18 px por día para que quepan la letra y el número del día
  const JT_LETRA_DIA = ["D", "L", "M", "M", "J", "V", "S"];  // por getDay(): domingo = 0
  const JOURNEY_AGRUPAR_NOMBRE = { secuencia: "Secuencia", periodicidad: "Periodicidad", categoria: "Categoría", periodo: "Periodo" };
  const JT_ORDEN = { periodicidad: ["Semestral", "Cuatrimestral", "Bimestral", "Todas"], categoria: ["Correo", "Llamadas", "Recordatorio", "Preparación", "Pausa"] };
  function isoLocal(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function isoMasDias(iso, n) { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return isoLocal(d); }
  function diasEntre(a, b) { return Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / DIA_MS); }

  function renderJourneyTimeline(acts, S) {
    const cont = document.getElementById("journeyTimeline"); if (!cont) return;
    const btns = document.getElementById("journeyAgruparBtns");
    if (btns) btns.querySelectorAll(".tend-btn").forEach(function (b) {
      b.classList.toggle("tend-btn--active", b.getAttribute("data-agrupar") === _journeyAgrupar);
      if (!b._wired) { b._wired = true; b.addEventListener("click", function () { _journeyAgrupar = this.getAttribute("data-agrupar"); renderJourneyContent(); }); }
    });
    const ley = document.getElementById("journeyLeyenda");
    if (ley) ley.innerHTML = Object.keys(JOURNEY_COLOR_PERIODICIDAD).map(function (p) {
      return '<span><i style="background:' + JOURNEY_COLOR_PERIODICIDAD[p] + '"></i>' + esc(p) + '</span>';
    }).join("") + '<span class="jt-ley-sep"></span><span><i class="jt-ley-barra"></i>Rango de fechas</span><span><i class="jt-ley-punto"></i>Fecha exacta</span>' +
      '<span><i class="jt-ley-hoy"></i>Hoy</span><span><i class="jt-ley-pausa"></i>Pausa</span>';

    const conFecha = acts.filter(function (a) { return a.inicio; });
    if (!conFecha.length) { cont.innerHTML = '<div class="spotlight-empty" style="padding:16px">Sin actividades con fecha con los filtros aplicados</div>'; return; }
    const hoy = isoToday();
    let ini = conFecha.reduce(function (m, a) { return a.inicio < m ? a.inicio : m; }, hoy);
    let fin = conFecha.reduce(function (m, a) { const f = a.fin || a.inicio; return f > m ? f : m; }, hoy);
    ini = isoMasDias(ini, -((new Date(ini + "T00:00:00").getDay() + 6) % 7));  // al lunes
    fin = isoMasDias(fin, 7);
    const dias = diasEntre(ini, fin) + 1, ancho = dias * JT_DIA_PX;
    const x = function (iso) { return diasEntre(ini, iso) * JT_DIA_PX; };

    // Encabezado: meses y, debajo, cada día con su letra (L M M J V S D) y su número.
    let meses = "", semanas = "", rejilla = "", nMes = 0;
    const hoyIso = isoToday();
    for (let i = 0; i < dias; i++) {
      const iso = isoMasDias(ini, i), d = new Date(iso + "T00:00:00");
      if (i === 0 || d.getDate() === 1) {
        const finMes = Math.min(dias, i + (new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1));
        const pos = 'left:' + i * JT_DIA_PX + 'px;width:' + (finMes - i) * JT_DIA_PX + 'px';
        meses += '<div class="jt-mes" style="' + pos + '">' + MESES_CORTOS[d.getMonth()] + ' ' + d.getFullYear() + '</div>';
        if (nMes++ % 2) rejilla += '<div class="jt-mes-fondo" style="' + pos + '"></div>';  // meses alternos con fondo tenue
      }
      const finde = d.getDay() === 0 || d.getDay() === 6;
      semanas += '<div class="jt-dia' + (finde ? ' jt-dia--finde' : '') + (d.getDay() === 1 ? ' jt-dia--lunes' : '') + (iso === hoyIso ? ' jt-dia--hoy' : '') +
        '" style="left:' + i * JT_DIA_PX + 'px;width:' + JT_DIA_PX + 'px" title="' + esc(fechaCorta(iso)) + '"><b>' + JT_LETRA_DIA[d.getDay()] + '</b><span>' + d.getDate() + '</span></div>';
      if (finde) rejilla += '<div class="jt-finde" style="left:' + i * JT_DIA_PX + 'px;width:' + JT_DIA_PX + 'px"></div>';
      if (d.getDay() === 1) rejilla += '<div class="jt-linea" style="left:' + i * JT_DIA_PX + 'px"></div>';
    }
    const pausas = acts.filter(function (a) { return a.categoria === "Pausa" && a.inicio; }).map(function (a) {
      return '<div class="jt-pausa" style="left:' + x(a.inicio) + 'px;width:' + (diasEntre(a.inicio, a.fin || a.inicio) + 1) * JT_DIA_PX + 'px" title="' + esc(a.actividad + " · " + fechaJourney(a)) + '"></div>';
    }).join("");
    const xHoy = x(hoy) + JT_DIA_PX / 2;
    const lineaHoy = '<div class="jt-hoy" style="left:' + xHoy + 'px" title="Hoy"></div>';
    // Grupo con nombre legible (las secuencias de rematrícula vienen como "2.1", "3"…).
    const nombreGrupo = function (k) { return _journeyAgrupar === "secuencia" && /^\d/.test(k) ? "Correo " + k + " · rematrícula" : k; };
    // En la barra, el nombre corto de la actividad: "Correo 2.1 (1 de 3) · Bimestral · Pre y Pos" -> "Correo 2.1 (1 de 3)".
    const corto = function (a) { return a.actividad.split(" · ")[0]; };

    // Grupos y carriles.
    const grupos = {};
    conFecha.filter(function (a) { return a.categoria !== "Pausa"; }).forEach(function (a) { (grupos[a[_journeyAgrupar] || "—"] = grupos[a[_journeyAgrupar] || "—"] || []).push(a); });
    const orden = JT_ORDEN[_journeyAgrupar];
    const claves = Object.keys(grupos).sort(function (a, b) {
      if (orden) return (orden.indexOf(a) + 1 || 99) - (orden.indexOf(b) + 1 || 99);
      const pa = grupos[a].reduce(function (m, x) { return x.inicio < m ? x.inicio : m; }, "9999"), pb = grupos[b].reduce(function (m, x) { return x.inicio < m ? x.inicio : m; }, "9999");
      return pa.localeCompare(pb) || a.localeCompare(b);
    });
    const filas = claves.map(function (k) {
      const items = grupos[k].slice().sort(function (a, b) { return a.inicio.localeCompare(b.inicio); });
      const carriles = [];  // último día ocupado de cada carril
      const html = items.map(function (a) {
        const ultimo = a.fin && a.fin !== a.inicio ? a.fin : isoMasDias(a.inicio, JT_PUNTO_DIAS - 1);
        let c = carriles.findIndex(function (u) { return u < a.inicio; });
        if (c === -1) { c = carriles.length; carriles.push(ultimo); } else carriles[c] = ultimo;
        const s = S(a), color = JOURNEY_COLOR_PERIODICIDAD[a.periodicidad] || "#9C8C7E";
        const rango = a.fin && a.fin !== a.inicio;
        const titulo = a.actividad + "\n" + fechaJourney(a) + "\n" + a.estado + " · " + JOURNEY_SIT[s][0] + "\n" + a.periodicidad + " · " + a.nivel + " · " + a.periodo +
          "\nResponsable: " + (a.responsables.join(", ") || "sin asignar");
        const cls = "jt-item " + (rango ? "jt-barra" : "jt-punto") + " jt-item--" + s;
        const estilo = "left:" + x(a.inicio) + "px;top:" + (c * JT_CARRIL_PX + 7) + "px;" +
          (rango ? "width:" + (diasEntre(a.inicio, a.fin) + 1) * JT_DIA_PX + "px;" : "") + "--jt-color:" + color;
        const texto = rango ? '<span>' + (s === "realizada" ? "✓ " : "") + esc(corto(a)) + '</span>' : (s === "realizada" ? '<span class="jt-check">✓</span>' : "");
        return a.url ? '<a class="' + cls + '" style="' + estilo + '" href="' + esc(a.url) + '" target="_blank" rel="noopener" title="' + esc(titulo) + '">' + texto + '</a>'
          : '<div class="' + cls + '" style="' + estilo + '" title="' + esc(titulo) + '">' + texto + '</div>';
      }).join("");
      const alto = Math.max(1, carriles.length) * JT_CARRIL_PX + 12;
      return '<div class="jt-fila" style="min-height:' + alto + 'px"><div class="jt-etiqueta" title="' + esc(nombreGrupo(k)) + '">' +
        '<span class="jt-et-nombre">' + esc(nombreGrupo(k)) + '</span><span class="jt-et-n">' + items.length + '</span></div>' +
        '<div class="jt-pista" style="width:' + ancho + 'px;height:' + alto + 'px">' + html + '</div></div>';
    }).join("");

    cont.innerHTML = '<div class="jt-interior" style="width:' + (ancho + JT_ETIQUETA_PX) + 'px">' +
      '<div class="jt-encabezado"><div class="jt-etiqueta jt-etiqueta--vacia">' + esc(JOURNEY_AGRUPAR_NOMBRE[_journeyAgrupar]) + '</div><div class="jt-escala" style="width:' + ancho + 'px">' + meses + semanas + '</div></div>' +
      '<div class="jt-cuerpo"><div class="jt-fondo" style="width:' + ancho + 'px">' + rejilla + pausas + lineaHoy + '</div>' + filas + '</div></div>';
    // Arranca mostrando la semana anterior a hoy.
    requestAnimationFrame(function () { cont.scrollLeft = Math.max(0, x(hoy) - 7 * JT_DIA_PX); });
  }

  function populateJourneyFilterBar() {
    const bar = document.getElementById("journeyFilterBar"); if (!bar || !STATE.journey) return;
    const acts = STATE.journey.actividades;
    const uniq = function (k) { return Array.from(new Set(acts.map(function (a) { return a[k]; }).filter(Boolean))).sort(); };
    const dropsHtml =
      buildMsDropHTML("periodicidad", "Periodicidad", "bi-calendar3", uniq("periodicidad"), JOURNEY_FILTER) +
      buildMsDropHTML("nivel", "Nivel", "bi-mortarboard", uniq("nivel"), JOURNEY_FILTER) +
      buildMsDropHTML("periodo", "Periodo", "bi-calendar-range", uniq("periodo"), JOURNEY_FILTER) +
      buildMsDropHTML("categoria", "Categoría", "bi-tag", uniq("categoria"), JOURNEY_FILTER) +
      buildMsDropHTML("secuencia", "Secuencia", "bi-diagram-3", uniq("secuencia"), JOURNEY_FILTER) +
      buildMsDropHTML("estado", "Estado", "bi-circle-half", uniq("estado"), JOURNEY_FILTER);
    bar.innerHTML = '<div class="gfb-inner"><span class="gfb-title"><i class="bi bi-funnel-fill"></i> Filtros</span>' +
      '<div class="gfb-drops" id="journeyFilterDrops">' + dropsHtml + '</div>' +
      '<button class="gfb-clear" id="journeyFilterClear"><i class="bi bi-x-circle"></i> Limpiar</button></div>';
    wireFilterBar("journeyFilterBar", "journeyFilterDrops", JOURNEY_FILTER, function () { renderJourneyContent(); }, []);
    const clearBtn = document.getElementById("journeyFilterClear");
    if (clearBtn) clearBtn.addEventListener("click", function () {
      Object.keys(JOURNEY_FILTER).forEach(function (k) { JOURNEY_FILTER[k] = []; });
      populateJourneyFilterBar(); renderJourneyContent();
    });
  }

  function renderJourney() {
    const vacio = document.getElementById("journeySinDatos"), contenido = document.getElementById("journeyContenido");
    if (!STATE.journey) { if (vacio) vacio.style.display = ""; if (contenido) contenido.style.display = "none"; return; }
    if (vacio) vacio.style.display = "none"; if (contenido) contenido.style.display = "";
    const fuente = document.getElementById("journeyFuente");
    if (fuente) {
      const g = STATE.journey.generado_en ? new Date(STATE.journey.generado_en + (/[zZ]|[+-]\d\d:?\d\d$/.test(STATE.journey.generado_en) ? "" : "Z")) : null;
      fuente.innerHTML = 'Fuente: <a href="' + esc(STATE.journey.fuente_url) + '" target="_blank" rel="noopener">' + esc(STATE.journey.fuente) +
        ' <i class="bi bi-box-arrow-up-right"></i></a>' + (g && !isNaN(g) ? ' · actualizado ' + g.toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" }) : '');
    }
    populateJourneyFilterBar();
    renderJourneyContent();
  }

  function renderJourneyContent() {
    if (!STATE.journey) return;
    const acts = journeyFiltradas();
    const sit = {}; acts.forEach(function (a) { sit[a.url || a.actividad + a.inicio] = situacionJourney(a); });
    const S = function (a) { return sit[a.url || a.actividad + a.inicio]; };
    const trabajo = acts.filter(function (a) { return S(a) !== "pausa"; });
    const hechas = trabajo.filter(function (a) { return S(a) === "realizada"; }).length;
    const cuenta = function (s) { return trabajo.filter(function (a) { return S(a) === s; }).length; };
    const listas = trabajo.filter(function (a) { return a.estado === "Listo para enviar"; }).length;
    const correos = trabajo.filter(function (a) { return a.categoria === "Correo"; }).length;

    const grid = document.getElementById("kpiJourneyGrid");
    if (grid) grid.innerHTML =
      kpi("Avance del journey", pct(hechas, trabajo.length) + "%", "sla", "bi-signpost-split", hechas + " de " + trabajo.length + " actividades enviadas o realizadas") +
      kpi("Actividades", trabajo.length, "info", "bi-list-ol", correos + " correos · " + (trabajo.length - correos) + " llamadas, preparación y recordatorios") +
      kpi("Vencidas sin realizar", cuenta("vencida"), "vencido", "bi-calendar-x", "ya pasó su fecha") +
      kpi("Hoy y en curso", cuenta("hoy") + cuenta("en_curso"), "riesgo", "bi-calendar-check", cuenta("hoy") + " empiezan hoy · " + cuenta("en_curso") + " en un rango que incluye hoy") +
      kpi("Próximos 7 días", cuenta("proxima"), "info", "bi-calendar-event", "empiezan en la próxima semana") +
      kpi("Listas para enviar", listas, "normal", "bi-send-check", "preparadas, aún sin enviar");

    renderJourneyTimeline(acts, S);

    // Próximas 2 semanas: vencidas, hoy, en curso y las que empiezan en 14 días, sin realizar.
    const URG = { vencida: 0, hoy: 1, en_curso: 2, proxima: 3, programada: 4 };
    const prox = trabajo.filter(function (a) {
      const s = S(a); return s === "vencida" || s === "hoy" || s === "en_curso" || (s !== "realizada" && diasHasta(a.inicio) !== null && diasHasta(a.inicio) <= 14);
    }).sort(function (a, b) { return (URG[S(a)] - URG[S(b)]) || String(a.inicio).localeCompare(String(b.inicio)); });
    const cont = document.getElementById("journeyProximas");
    if (cont) cont.innerHTML = prox.length ? prox.map(function (a) {
      const s = JOURNEY_SIT[S(a)], d = diasHasta(a.inicio);
      const cuando = S(a) === "vencida" ? "venció " + fechaCorta(a.fin || a.inicio) : S(a) === "en_curso" ? "hasta " + fechaCorta(a.fin) : d === 0 ? "hoy" : "en " + d + " días";
      return '<div class="journey-item journey-item--' + S(a) + '">' +
        '<div class="journey-item-fecha"><i class="bi ' + (JOURNEY_ICONO[a.categoria] || "bi-dot") + '"></i> ' + esc(fechaJourney(a)) + '</div>' +
        '<div class="journey-item-nombre">' + (a.url ? '<a href="' + esc(a.url) + '" target="_blank" rel="noopener">' + esc(a.actividad) + '</a>' : esc(a.actividad)) + '</div>' +
        '<div class="journey-item-meta"><span class="status-pill status-pill--' + (s[1] || "normal") + '">' + s[0] + (S(a) === "hoy" ? "" : ' · ' + esc(cuando)) + '</span>' +
        '<span>' + esc(a.estado) + '</span><span>' + esc(a.periodo) + '</span>' +
        (a.responsables.length ? '<span><i class="bi bi-person"></i> ' + esc(a.responsables.join(", ")) + '</span>' : '<span class="journey-sin-resp">Sin responsable</span>') + '</div></div>';
    }).join("") : '<div class="spotlight-empty">Nada pendiente en las próximas 2 semanas con los filtros aplicados</div>';

    // Actividades por mes (fecha de inicio), apiladas por periodicidad.
    const meses = Array.from(new Set(trabajo.map(function (a) { return (a.inicio || "").slice(0, 7); }).filter(Boolean))).sort();
    const pers = Object.keys(JOURNEY_COLOR_PERIODICIDAD).filter(function (p) { return trabajo.some(function (a) { return a.periodicidad === p; }); });
    renderChart("chartJourneyMes", "bar", { labels: meses.map(function (m) { return MESES_CORTOS[+m.slice(5, 7) - 1] + " " + m.slice(0, 4); }),
      datasets: pers.map(function (p) {
        return { label: p, backgroundColor: JOURNEY_COLOR_PERIODICIDAD[p], data: meses.map(function (m) { return trabajo.filter(function (a) { return a.periodicidad === p && (a.inicio || "").slice(0, 7) === m; }).length; }) };
      }) }, Object.assign(stackedBarOpts(), { plugins: Object.assign(stackedBarOpts().plugins, { pctLabels: { modo: "valor" } }) }));
    renderChart("chartJourneyEstado", "doughnut", toChartDataDoughnut(countBy(trabajo, "estado"), null, JOURNEY_COLOR_ESTADO), doughnutOpts());

    // Cronograma completo.
    const sel = "#tableJourney";
    if (dtRegistry[sel]) { try { dtRegistry[sel].destroy(); } catch (e) {} delete dtRegistry[sel]; }
    const tbody = document.querySelector(sel + " tbody");
    if (tbody) tbody.innerHTML = acts.map(function (a) {
      const s = JOURNEY_SIT[S(a)];
      const pill = s[1] ? '<span class="status-pill status-pill--' + s[1] + '">' + s[0] + '</span>' : '<span class="area-chip">' + s[0] + '</span>';
      return '<tr class="' + (S(a) === "vencida" ? "row--vencido" : "") + '">' +
        '<td data-order="' + esc(a.inicio || "9999") + '">' + esc(fechaJourney(a)) + (a.semana ? '<span class="progress-text">' + esc(a.semana.replace(/^[A-Z]+\d+(\s*y\s*[A-Z]+\d+)?\s*·\s*/, "")) + '</span>' : '') + '</td>' +
        '<td><strong>' + esc(a.actividad) + '</strong>' + (a.secuencia ? '<span class="progress-text">' + esc(a.secuencia) + (a.variante ? " · variante " + esc(a.variante) : "") + '</span>' : '') + '</td>' +
        '<td><i class="bi ' + (JOURNEY_ICONO[a.categoria] || "bi-dot") + '"></i> ' + esc(a.categoria) + '</td>' +
        '<td>' + esc(a.periodicidad) + '</td><td>' + esc(a.nivel) + '</td><td>' + esc(a.periodo) + '</td>' +
        '<td>' + esc(a.estado) + '</td><td>' + pill + '</td>' +
        '<td>' + esc(a.responsables.join(", ") || "—") + '</td>' +
        '<td>' + (a.pieza ? '<a href="' + esc(a.pieza) + '" target="_blank" rel="noopener" title="Ver el texto del correo en Notion"><i class="bi bi-envelope-paper"></i> Ver</a>' : '—') + '</td>' +
        '<td>' + (a.url ? '<a href="' + esc(a.url) + '" target="_blank" rel="noopener" title="Abrir en Notion"><i class="bi bi-box-arrow-up-right"></i></a>' : '') + '</td></tr>';
    }).join("");
    dtRegistry[sel] = $(sel).DataTable({ language: DT_LANG_ES, paging: true, pageLength: 20, order: [[0, "asc"]], dom: "frtipB", buttons: DT_BUTTONS,
      columnDefs: [{ targets: [9, 10], orderable: false }] });
  }

  /* ====================== BÚSQUEDA GLOBAL ====================== */

  function searchAllTables(val) { Object.keys(dtRegistry).forEach(function (sel) { try { if (dtRegistry[sel]) dtRegistry[sel].search(val).draw(); } catch (e) {} }); }
  function wireGlobalSearch() {
    const input = document.getElementById("globalSearch"); if (!input) return;
    let debounceTimer = null;
    input.addEventListener("input", function () { const val = this.value; clearTimeout(debounceTimer); debounceTimer = setTimeout(function () { searchAllTables(val); }, 250); });
    input.addEventListener("keydown", function (e) { if (e.key === "Escape") { input.value = ""; searchAllTables(""); } });
  }

  /* ============================ EVENTOS UI ============================ */

  function wireNav() {
    document.querySelectorAll(".nav-link[data-view]").forEach(function (btn) { btn.addEventListener("click", function () {
      // "Casos" despliega su submenú de categorías; si ya estaba en Casos, lo pliega/despliega.
      if (btn.getAttribute("data-view") === "casos") toggleNavCasosSub(btn.classList.contains("active") ? undefined : true);
      switchView(btn.getAttribute("data-view")); closeAllDropdowns();
    }); });
    toggleNavCasosSub(true);
  }
  function toggleNavCasosSub(open) {
    const sub = document.getElementById("navCasosSub"), btn = document.querySelector('.nav-link[data-view="casos"]');
    if (!sub || !btn) return;
    const isOpen = open === undefined ? !sub.classList.contains("is-open") : open;
    sub.classList.toggle("is-open", isOpen); btn.classList.toggle("is-sub-open", isOpen);
  }
  function wireSidebarMobile() {
    const sidebar = document.getElementById("sidebar"), overlay = document.getElementById("sidebarOverlay");
    const openBtn = document.getElementById("sidebarOpen"), closeBtn = document.getElementById("sidebarClose");
    function open() { if (sidebar) sidebar.classList.add("is-open"); if (overlay) overlay.classList.add("is-open"); }
    function close() { if (sidebar) sidebar.classList.remove("is-open"); if (overlay) overlay.classList.remove("is-open"); }
    if (openBtn) openBtn.addEventListener("click", open);
    if (closeBtn) closeBtn.addEventListener("click", close);
    if (overlay) overlay.addEventListener("click", close);
  }
  function wireRefreshButton() {
    const btn = document.getElementById("refreshNowBtn"); if (!btn) return;
    btn.addEventListener("click", function () { btn.classList.add("is-spinning"); loadAllData(true).then(function () { setTimeout(function () { btn.classList.remove("is-spinning"); }, 400); }); });
  }

  /* ============================== INICIO ============================== */

  document.addEventListener("DOMContentLoaded", function () {
    const faltantes = [];
    if (!window.jQuery) faltantes.push("jQuery");
    else if (!window.jQuery.fn || !window.jQuery.fn.DataTable) faltantes.push("DataTables");
    if (!window.Chart) faltantes.push("Chart.js");
    if (faltantes.length) {
      STATE.errorLibs = "No se cargó " + faltantes.join(", ") + " (revise la carpeta lib/). Tablas y/o gráficos no se mostrarán.";
      console.error("[init] " + STATE.errorLibs);
      renderErrorBanners();
    }
    setChartDefaults();
    // Sin anchos calculados por DataTables: los calcula mal si la tabla se dibuja en una
    // pestaña oculta (Gestión → Responsables/Grupos). El navegador reparte según contenido.
    if (window.jQuery && jQuery.fn.dataTable) jQuery.extend(jQuery.fn.dataTable.defaults, { autoWidth: false });
    wireNav(); wireGestionTabs(); wireSidebarMobile(); wireRefreshButton(); wireGlobalSearch();
    loadAllData(true).then(function () {
      abrirDesdeHash();
      window.addEventListener("hashchange", abrirDesdeHash);
      setInterval(function () { loadAllData(false); }, CONFIG.refreshIntervalMs);
    });
  });

})();
