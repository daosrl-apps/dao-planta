// DAO PLANTA — MODULO RRHH (ENTORNO DE PRUEBA)

const state = {
  config: {},
  categorias: [],
  empleados: [],
  adelantos: [],
  liquidaciones: [],
  currentScreen: 'screen-resumen',
  // Active liquidation editor state
  liq: {
    id: null,
    mes: '2026-11',
    empleado_id: null,
    foto_planilla: '',
    photoRotation: 0,
    photoZoom: 1,
    photoPanX: 0,
    photoPanY: 0,
    dias_planilla: [],
    adelantos_lista: [],
    lastSabadosVal: 0,
    snapshot: null, // Frozen historical metadata when editing an existing liquidation
  },
};

const MESES_CORTO = ['', 'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const MESES_LARGO = ['', 'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

function parseDetectedMesToYYYYMM(mesDetectado, fallbackMes) {
  if (!mesDetectado) return null;
  const clean = String(mesDetectado).trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const map = {
    enero: '01', ene: '01',
    febrero: '02', feb: '02',
    marzo: '03', mar: '03',
    abril: '04', abr: '04',
    mayo: '05', may: '05',
    junio: '06', jun: '06',
    julio: '07', jul: '07',
    agosto: '08', ago: '08',
    septiembre: '09', setiembre: '09', sep: '09', set: '09',
    octubre: '10', oct: '10',
    noviembre: '11', nov: '11',
    diciembre: '12', dic: '12',
  };
  let monthNum = null;
  for (const [k, v] of Object.entries(map)) {
    if (clean.includes(k)) {
      monthNum = v;
      break;
    }
  }
  if (!monthNum) return null;
  const yearMatch = clean.match(/\b(20\d{2})\b/);
  const baseYear = (fallbackMes && fallbackMes.slice(0, 4)) || String(new Date().getFullYear());
  const year = yearMatch ? yearMatch[1] : baseYear;
  return `${year}-${monthNum}`;
}

// --- FORMATTERS ---
function fmtARS(val, decimals = 0) {
  const num = Number(val || 0);
  const neg = num < 0;
  const abs = Math.abs(num);
  const fixed = decimals > 0 ? abs.toFixed(decimals) : Math.round(abs).toString();
  const [intPart, decPart] = fixed.split('.');
  const withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const formatted = decPart !== undefined ? `${withDots},${decPart}` : withDots;
  return neg ? `-$ ${formatted}` : `$ ${formatted}`;
}

function fmtNum(val) {
  const num = Number(val || 0);
  if (Math.abs(num - Math.round(num)) < 1e-6) return String(Math.round(num));
  return num.toFixed(2).replace(/0+$/, '').replace(/\.$/, '').replace('.', ',');
}

function fmtThousands(val) {
  const n = Math.round(Number(val || 0));
  return String(Math.max(0, n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function parseMoney(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits ? Number(digits) : 0;
}

function getMoneyInput(id) {
  const el = document.getElementById(id);
  return el ? parseMoney(el.value) : 0;
}

function setMoneyInput(id, val, allowEmpty = false) {
  const el = document.getElementById(id);
  if (!el) return;
  if (allowEmpty && (val === '' || val === null || val === undefined || Number(val) === 0)) {
    el.value = '';
    return;
  }
  el.value = fmtThousands(val);
}

function attachMoneyInputFormatters() {
  document.querySelectorAll('input.money-input').forEach(inp => {
    if (inp.dataset.moneyBound) return;
    inp.dataset.moneyBound = '1';
    inp.addEventListener('input', () => {
      const raw = inp.value;
      const selStart = inp.selectionStart ?? raw.length;
      const digitsBeforeCaret = raw.slice(0, selStart).replace(/\D/g, '').length;
      const allDigits = raw.replace(/\D/g, '');
      if (!allDigits) {
        inp.value = '';
        return;
      }
      const cleaned = allDigits.replace(/^0+(?=\d)/, '');
      const formatted = cleaned.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      inp.value = formatted;
      let pos = 0;
      let seen = 0;
      while (pos < formatted.length && seen < digitsBeforeCaret) {
        if (/\d/.test(formatted[pos])) seen++;
        pos++;
      }
      try { inp.setSelectionRange(pos, pos); } catch (_) {}
    });
  });
}

function fmtMesCorto(mesStr) {
  if (!mesStr || !mesStr.includes('-')) return mesStr || '';
  const [y, m] = mesStr.split('-');
  return `${MESES_CORTO[parseInt(m, 10)] || m} ${y}`;
}

function fmtMesLargo(mesStr) {
  if (!mesStr || !mesStr.includes('-')) return mesStr || '';
  const [y, m] = mesStr.split('-');
  return `${MESES_LARGO[parseInt(m, 10)] || m} ${y}`;
}

function tipoLabel(tipo) {
  if (tipo === 'planta') return '<span class="badge badge-info">Planta</span>';
  if (tipo === 'encargado') return '<span class="badge badge-gold">Encargado</span>';
  return '<span class="badge badge-muted">Fijo</span>';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// --- TOAST ---
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 250);
  }, 3500);
}

// --- API HELPER ---
async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
}

// --- NAVIGATION ---
function showScreen(screenId) {
  state.currentScreen = screenId;
  document.querySelectorAll('.content-screen').forEach(s => s.classList.remove('active'));
  const target = document.getElementById(screenId);
  if (target) target.classList.add('active');

  document.querySelectorAll('.nav-item').forEach(a => {
    a.classList.toggle('active', a.dataset.screen === screenId);
  });

  closeMobileSidebar();

  if (screenId === 'screen-resumen') loadResumen();
  if (screenId === 'screen-liquidar') initLiquidarScreen();
  if (screenId === 'screen-adelantos') loadAdelantos();
  if (screenId === 'screen-empleados') renderEmpleadosTable();
  if (screenId === 'screen-categorias') {
    renderCategoriasTable();
    loadHistorialEscalas();
  }
  if (screenId === 'screen-config') populateConfigForm();
}

function closeMobileSidebar() {
  document.getElementById('app-sidebar').classList.remove('open');
  document.getElementById('sidebar-backdrop').classList.remove('open');
}

// --- INITIAL LOAD ---
async function refreshCoreData() {
  const [config, categorias, empleados] = await Promise.all([
    apiFetch('/api/rrhh/config'),
    apiFetch('/api/rrhh/categorias'),
    apiFetch('/api/rrhh/empleados'),
  ]);
  state.config = config;
  state.categorias = categorias;
  state.empleados = empleados;
  populateAllDropdowns();
}

function populateAllDropdowns() {
  // Categorias select in Empleados form
  const empCatSel = document.getElementById('emp-categoria');
  const prevCat = empCatSel.value;
  empCatSel.innerHTML = state.categorias.map(c =>
    `<option value="${c.id}">${escapeHtml(c.nombre)} — ${fmtARS(c.sueldo_basico)} (${c.tipo_calculo})</option>`
  ).join('');
  if (prevCat) empCatSel.value = prevCat;

  // Empleados select in Liquidar
  const liqEmpSel = document.getElementById('liq-empleado');
  const prevLiqEmp = liqEmpSel.value || state.liq.empleado_id;
  const activeEmps = state.empleados.filter(e => e.activo !== false);
  liqEmpSel.innerHTML = activeEmps.length
    ? activeEmps.map(e =>
        `<option value="${e.id}">${escapeHtml(e.nombre)} (${escapeHtml(e.categoria_nombre)} — ${e.registrado ? 'En Blanco' : 'En Negro'})</option>`
      ).join('')
    : '<option value="">No hay empleados cargados</option>';
  if (prevLiqEmp && activeEmps.some(e => String(e.id) === String(prevLiqEmp))) {
    liqEmpSel.value = String(prevLiqEmp);
  }

  // Empleados select in Adelantos form
  const adEmpSel = document.getElementById('ad-empleado');
  adEmpSel.innerHTML = activeEmps.map(e =>
    `<option value="${e.id}">${escapeHtml(e.nombre)} (${escapeHtml(e.categoria_nombre)})</option>`
  ).join('');

  // Empleados filter in Resumen & Adelantos
  const filterOpts = '<option value="">Todos los empleados</option>' +
    state.empleados.map(e => `<option value="${e.id}">${escapeHtml(e.nombre)}</option>`).join('');
  const resEmpSel = document.getElementById('resumen-filter-emp');
  const prevResEmp = resEmpSel.value;
  resEmpSel.innerHTML = filterOpts;
  resEmpSel.value = prevResEmp;

  const adFilterEmp = document.getElementById('ad-filter-emp');
  const prevAdEmp = adFilterEmp.value;
  adFilterEmp.innerHTML = filterOpts;
  adFilterEmp.value = prevAdEmp;
}

// =========================================================================
// 1. RESUMEN / DASHBOARD
// =========================================================================
async function loadResumen() {
  const mesSel = document.getElementById('resumen-filter-mes');
  const empVal = document.getElementById('resumen-filter-emp').value;
  const regVal = document.getElementById('resumen-filter-reg').value;
  let mesVal = mesSel.value;

  const params = new URLSearchParams();
  if (mesVal && mesVal !== '__ALL__') params.set('mes', mesVal);
  if (empVal) params.set('empleado_id', empVal);
  if (regVal) params.set('registrado', regVal);

  try {
    const res = await apiFetch(`/api/rrhh/resumen?${params.toString()}`);

    // Populate month selector on first load or when months change
    const months = res.meses_disponibles || [];
    const currentMonth = new Date().toISOString().slice(0, 7);
    const allMonths = Array.from(new Set([...months, currentMonth])).sort().reverse();
    const prevSelected = mesSel.value;
    mesSel.innerHTML = `<option value="__ALL__">Todos los meses</option>` +
      allMonths.map(m => `<option value="${m}">${fmtMesLargo(m)}</option>`).join('');
    if (prevSelected && (prevSelected === '__ALL__' || allMonths.includes(prevSelected))) {
      mesSel.value = prevSelected;
    } else if (months.length > 0) {
      mesSel.value = months[0];
      if (!prevSelected) {
        // Reload filtered to latest liquidated month on initial open
        return loadResumen();
      }
    } else {
      mesSel.value = currentMonth;
    }

    const t = res.totales;
    document.getElementById('kpi-en-mano').textContent = fmtARS(t.total_a_pagar_en_mano);
    document.getElementById('kpi-recibos-count').textContent = `${t.cantidad_recibos} recibo${t.cantidad_recibos === 1 ? '' : 's'} liquidado${t.cantidad_recibos === 1 ? '' : 's'}`;
    document.getElementById('kpi-bruto').textContent = fmtARS(t.total_bruto);
    document.getElementById('kpi-blanco').textContent = fmtARS(t.total_blanco);
    document.getElementById('kpi-negro').textContent = fmtARS(t.total_negro);
    document.getElementById('kpi-adelantos').textContent = fmtARS(t.total_adelantos);
    document.getElementById('kpi-sabados').textContent = `${t.total_sabados_cantidad} días`;
    document.getElementById('kpi-sabados-monto').textContent = fmtARS(t.total_sabados_monto);
    document.getElementById('kpi-horas-extras').textContent = `${fmtNum(t.total_horas_extras_cantidad)} hs`;
    document.getElementById('kpi-horas-extras-monto').textContent = fmtARS(t.total_horas_extras_monto);

    const activeMes = mesSel.value;
    document.getElementById('resumen-table-subtitle').textContent =
      activeMes === '__ALL__' ? 'Todos los períodos' : fmtMesLargo(activeMes);

    // Pending active employees for selected month
    const pendBox = document.getElementById('resumen-pendientes-box');
    const pendChips = document.getElementById('resumen-pendientes-chips');
    if (activeMes && activeMes !== '__ALL__' && !empVal && !regVal) {
      const liqEmpIds = new Set(res.liquidaciones.map(l => l.empleado_id));
      const pending = state.empleados.filter(e => e.activo !== false && !liqEmpIds.has(e.id));
      if (pending.length > 0) {
        pendBox.classList.remove('hidden');
        pendChips.innerHTML = pending.map(e => `
          <button type="button" class="pending-chip" onclick="goLiquidar(${e.id}, '${activeMes}')">
            <span>${escapeHtml(e.nombre)}</span>
            <small style="opacity:0.75;">(${escapeHtml(e.categoria_nombre)})</small>
            <strong>Liquidar →</strong>
          </button>
        `).join('');
      } else {
        pendBox.classList.add('hidden');
      }
    } else {
      pendBox.classList.add('hidden');
    }

    // Table rows
    const tbody = document.getElementById('resumen-tbody');
    if (!res.liquidaciones.length) {
      tbody.innerHTML = `<tr><td colspan="12" style="text-align:center; padding: 28px; color: var(--text-muted);">No hay liquidaciones guardadas para este filtro. Hacé clic en <strong>+ Nueva Liquidación</strong> para crear una.</td></tr>`;
    } else {
      tbody.innerHTML = res.liquidaciones.map(l => `
        <tr>
          <td><strong>${escapeHtml(l.empleado_nombre)}</strong></td>
          <td>${escapeHtml(l.categoria_nombre)} ${tipoLabel(l.tipo_calculo)}</td>
          <td>${fmtMesCorto(l.mes)}</td>
          <td>${l.registrado ? '<span class="badge badge-info">En Blanco</span>' : '<span class="badge badge-muted">En Negro</span>'}</td>
          <td class="num">${fmtARS(l.subtotal)}</td>
          <td class="num">${l.monto_blanco > 0 ? fmtARS(l.monto_blanco) : '—'}</td>
          <td class="num">${fmtARS(l.monto_negro)}</td>
          <td class="num" style="color:${l.total_adelantos > 0 ? '#f87171' : 'inherit'}">${l.total_adelantos > 0 ? fmtARS(l.total_adelantos) : '—'}</td>
          <td class="num">${l.sabados_feriados_trabajados || 0}</td>
          <td class="num">${fmtNum(l.horas_extras || 0)}</td>
          <td class="num"><strong style="color: var(--primary-color);">${fmtARS(l.total_a_pagar)}</strong></td>
          <td>
            <div class="actions-cell">
              <button type="button" class="btn btn-secondary btn-sm" onclick="goLiquidar(${l.empleado_id}, '${l.mes}')">Editar</button>
              <a class="btn btn-success btn-sm" href="/api/rrhh/liquidaciones/${l.id}/pdf" title="Descargar PDF para WhatsApp">PDF</a>
              <button type="button" class="btn btn-danger btn-sm" onclick="deleteLiquidacion(${l.id}, '${escapeHtml(l.empleado_nombre)}')">✕</button>
            </div>
          </td>
        </tr>
      `).join('');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function goLiquidar(empleadoId, mes) {
  state.liq.empleado_id = empleadoId;
  state.liq.mes = mes;
  showScreen('screen-liquidar');
}

function openNuevaLiquidacion() {
  const mesFilter = document.getElementById('resumen-filter-mes').value;
  if (mesFilter && mesFilter !== '__ALL__') {
    state.liq.mes = mesFilter;
  }
  showScreen('screen-liquidar');
}

async function deleteLiquidacion(id, empName) {
  if (!confirm(`¿Seguro que querés eliminar la liquidación de ${empName}?`)) return;
  try {
    await apiFetch(`/api/rrhh/liquidaciones/${id}`, { method: 'DELETE' });
    showToast('Liquidación eliminada', 'success');
    loadResumen();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// =========================================================================
// 2. LIQUIDAR SUELDOS
// =========================================================================
async function initLiquidarScreen() {
  const mesInput = document.getElementById('liq-mes');
  const empSel = document.getElementById('liq-empleado');

  if (!mesInput.value) {
    mesInput.value = state.liq.mes || new Date().toISOString().slice(0, 7);
  } else if (state.liq.mes) {
    mesInput.value = state.liq.mes;
  }

  if (state.liq.empleado_id) {
    empSel.value = String(state.liq.empleado_id);
  } else if (empSel.options.length > 0) {
    state.liq.empleado_id = Number(empSel.value);
  }

  document.getElementById('lbl-pct-asis').textContent = fmtNum(state.config.porcentaje_asistencia_perfecta ?? 10);
  document.getElementById('lbl-pct-sup').textContent = fmtNum(state.config.porcentaje_supervision ?? 15);

  await loadLiquidacionEditor();
}

function getSelectedEmployeeAndCategory() {
  const empId = Number(document.getElementById('liq-empleado').value);
  const emp = state.empleados.find(e => e.id === empId) || null;
  const cat = emp ? state.categorias.find(c => c.id === emp.categoria_id) : null;
  return { emp, cat };
}

async function loadLiquidacionEditor() {
  const mes = document.getElementById('liq-mes').value;
  const { emp, cat } = getSelectedEmployeeAndCategory();
  if (!emp || !cat || !mes) {
    document.getElementById('receipt-paper').innerHTML = '<p style="color:#64748b; text-align:center; padding:30px;">Cargá al menos un empleado para comenzar a liquidar.</p>';
    return;
  }

  state.liq.mes = mes;
  state.liq.empleado_id = emp.id;

  // Show/hide mode-specific cards
  const tipo = cat.tipo_calculo || 'planta';
  document.getElementById('card-scanner-planilla').classList.toggle('hidden', tipo !== 'planta');
  document.getElementById('card-inputs-planta').classList.toggle('hidden', tipo !== 'planta');
  document.getElementById('card-inputs-encargado').classList.toggle('hidden', tipo !== 'encargado');
  document.getElementById('card-inputs-fijo').classList.toggle('hidden', tipo !== 'fijo');

  // Transferencia hint & availability
  const transInput = document.getElementById('liq-transferencia');
  const transHint = document.getElementById('hint-transferencia');
  if (emp.registrado) {
    transInput.disabled = false;
    transHint.textContent = 'Empleado registrado (En Blanco): el monto transferido se descuenta del saldo en mano.';
  } else {
    transInput.value = 0;
    transInput.disabled = true;
    transHint.textContent = 'Empleado no registrado (En Negro): no corresponde transferencia bancaria.';
  }

  // Fetch existing liquidation, advances for month, weekdays hint, and historical scale for that month
  const [existingList, adelantosMes, mesInfo, escalaMes] = await Promise.all([
    apiFetch(`/api/rrhh/liquidaciones?mes=${encodeURIComponent(mes)}&empleado_id=${emp.id}`),
    apiFetch(`/api/rrhh/adelantos?mes=${encodeURIComponent(mes)}&empleado_id=${emp.id}`),
    apiFetch(`/api/rrhh/mes-info?mes=${encodeURIComponent(mes)}`),
    apiFetch(`/api/rrhh/escalas-historicas?mes=${encodeURIComponent(mes)}`),
  ]);

  document.getElementById('planta-mes-habiles-hint').textContent =
    `${fmtMesLargo(mes)}: ${mesInfo.dias_habiles} días de Lun a Vie`;

  state.liq.adelantos_lista = adelantosMes.map(a => ({
    id: a.id,
    fecha: a.fecha,
    monto: a.monto,
    nota: a.nota || '',
  }));

  const existing = existingList[0] || null;
  const statusBadge = document.getElementById('liq-status-badge');
  const pdfBtn = document.getElementById('btn-preview-pdf');
  const escalaHint = document.getElementById('liq-escala-hint');

  if (existing) {
    state.liq.id = existing.id;
    state.liq.foto_planilla = existing.foto_planilla || '';
    state.liq.photoRotation = 0;
    state.liq.dias_planilla = existing.dias_planilla || [];
    state.liq.snapshot = {
      categoria_nombre: existing.categoria_nombre || cat.nombre,
      tipo_calculo: existing.tipo_calculo || cat.tipo_calculo,
      horas_diarias: existing.horas_diarias ?? cat.horas_diarias,
      dias_normales_base: existing.dias_normales_base ?? state.config.dias_normales_mes,
      valor_turno_noche: existing.valor_turno_noche ?? state.config.valor_turno_noche,
      porcentaje_asistencia: existing.porcentaje_asistencia ?? state.config.porcentaje_asistencia_perfecta,
      porcentaje_supervision: existing.porcentaje_supervision ?? state.config.porcentaje_supervision,
      multiplicador_hora_extra: existing.multiplicador_hora_extra ?? state.config.multiplicador_hora_extra,
    };
    statusBadge.className = 'status-pill status-saved';
    statusBadge.textContent = '✓ Guardada (Editando)';
    pdfBtn.disabled = false;

    setMoneyInput('liq-sueldo-basico', existing.sueldo_basico ?? cat.sueldo_basico);
    setMoneyInput('liq-valor-sabado', existing.valor_sabado ?? cat.valor_sabado);
    escalaHint.textContent = `Valores congelados de esta liquidación guardada (Categoría: ${state.liq.snapshot.categoria_nombre}). Los aumentos posteriores no modifican este mes.`;

    // Re-sync mode panels to the saved historical tipo_calculo
    const savedTipo = state.liq.snapshot.tipo_calculo || 'planta';
    document.getElementById('card-scanner-planilla').classList.toggle('hidden', savedTipo !== 'planta');
    document.getElementById('card-inputs-planta').classList.toggle('hidden', savedTipo !== 'planta');
    document.getElementById('card-inputs-encargado').classList.toggle('hidden', savedTipo !== 'encargado');
    document.getElementById('card-inputs-fijo').classList.toggle('hidden', savedTipo !== 'fijo');

    document.getElementById('liq-dias-normales').value = existing.dias_normales_trabajados ?? 0;
    document.getElementById('liq-feriados').value = existing.feriados ?? 0;
    document.getElementById('liq-sabados').value = existing.sabados_feriados_trabajados ?? 0;
    document.getElementById('liq-sabados-pagados').value = existing.sabados_feriados_pagados_efectivo ?? existing.sabados_feriados_trabajados ?? 0;
    state.liq.lastSabadosVal = Number(existing.sabados_feriados_trabajados ?? 0);
    document.getElementById('liq-horas-extras').value = existing.horas_extras ?? 0;
    document.getElementById('liq-turnos-noche').value = existing.turnos_noche ?? 0;
    document.getElementById('liq-asistencia').checked = Boolean(existing.asistencia_perfecta);
    document.getElementById('liq-supervision').checked = Boolean(existing.supervision);
    setMoneyInput('liq-combustible', existing.combustible ?? 0);
    setMoneyInput('liq-telefono', existing.telefono ?? 0);
    setMoneyInput('liq-transferencia', emp.registrado ? (existing.transferencia ?? 0) : 0);
    document.getElementById('liq-aguinaldo-check').checked = Boolean(existing.incluir_aguinaldo);
    document.getElementById('liq-aguinaldo-monto').disabled = !existing.incluir_aguinaldo;
    setMoneyInput('liq-aguinaldo-monto', existing.incluir_aguinaldo ? (existing.importe_aguinaldo || '') : '', true);
    document.getElementById('liq-notas').value = existing.notas || '';

    renderScannerSectionFromState();
  } else {
    state.liq.id = null;
    state.liq.foto_planilla = '';
    state.liq.photoRotation = 0;
    state.liq.dias_planilla = [];
    state.liq.snapshot = null;
    statusBadge.className = 'status-pill status-new';
    statusBadge.textContent = 'Nueva liquidación';
    pdfBtn.disabled = true;

    // Look up category rate from historical scale for this month if available
    const histCats = (escalaMes && escalaMes.categorias) || [];
    const matchedHistCat = histCats.find(hc => hc.id === cat.id || hc.nombre === cat.nombre) || cat;
    setMoneyInput('liq-sueldo-basico', matchedHistCat.sueldo_basico ?? cat.sueldo_basico);
    setMoneyInput('liq-valor-sabado', matchedHistCat.valor_sabado ?? cat.valor_sabado);
    if (escalaMes && escalaMes.mes_aplicado) {
      escalaHint.textContent = `Usando escala guardada de ${fmtMesLargo(escalaMes.mes_aplicado)}. Si este mes tenía otro básico (antes de un aumento), podés editarlo directo acá arriba.`;
    } else {
      escalaHint.textContent = `Usando escala vigente actual. Si estás cargando un mes viejo (antes de un aumento), podés editar el básico y sábado acá sin tocar tus categorías actuales.`;
    }

    document.getElementById('liq-dias-normales').value = mesInfo.dias_habiles;
    document.getElementById('liq-feriados').value = 0;
    document.getElementById('liq-sabados').value = 0;
    document.getElementById('liq-sabados-pagados').value = 0;
    state.liq.lastSabadosVal = 0;
    document.getElementById('liq-horas-extras').value = 0;
    document.getElementById('liq-turnos-noche').value = 0;
    document.getElementById('liq-asistencia').checked = true;
    document.getElementById('liq-supervision').checked = Boolean(emp.cobra_supervision);
    setMoneyInput('liq-combustible', 0);
    setMoneyInput('liq-telefono', 0);
    setMoneyInput('liq-transferencia', 0);
    document.getElementById('liq-aguinaldo-check').checked = false;
    document.getElementById('liq-aguinaldo-monto').disabled = true;
    setMoneyInput('liq-aguinaldo-monto', '', true);
    document.getElementById('liq-notas').value = '';

    renderScannerSectionFromState();
  }

  renderInlineAdelantos();
  updateLiveReceipt();
}

function renderInlineAdelantos() {
  const listEl = document.getElementById('liq-adelantos-list');
  const badgeEl = document.getElementById('liq-adelantos-total-badge');
  const list = state.liq.adelantos_lista || [];
  const total = list.reduce((s, a) => s + Number(a.monto || 0), 0);
  badgeEl.textContent = fmtARS(total);

  if (!list.length) {
    listEl.innerHTML = '<span class="text-muted">Sin adelantos registrados para este mes.</span>';
  } else {
    listEl.innerHTML = list.map(a => `
      <span class="adelanto-chip">
        <span>${fmtARS(a.monto)}${a.nota ? ` — ${escapeHtml(a.nota)}` : ''}</span>
      </span>
    `).join('');
  }
}

function collectLiqPayload() {
  const { emp, cat } = getSelectedEmployeeAndCategory();
  const incluirAguinaldo = document.getElementById('liq-aguinaldo-check').checked;
  const aguinaldoRaw = document.getElementById('liq-aguinaldo-monto').value.trim();
  const snap = state.liq.snapshot;

  return {
    empleado_id: emp.id,
    mes: document.getElementById('liq-mes').value,
    tipo_calculo: (snap && snap.tipo_calculo) || cat.tipo_calculo,
    categoria_nombre: (snap && snap.categoria_nombre) || cat.nombre,
    sueldo_basico: getMoneyInput('liq-sueldo-basico'),
    valor_sabado: getMoneyInput('liq-valor-sabado'),
    valor_adicional_feriado: getMoneyInput('liq-valor-sabado'),
    horas_diarias: (snap && snap.horas_diarias) || cat.horas_diarias,
    dias_normales_base: (snap && snap.dias_normales_base) || state.config.dias_normales_mes,
    valor_turno_noche: (snap && snap.valor_turno_noche) ?? state.config.valor_turno_noche,
    porcentaje_asistencia: (snap && snap.porcentaje_asistencia) ?? state.config.porcentaje_asistencia_perfecta,
    porcentaje_supervision: (snap && snap.porcentaje_supervision) ?? state.config.porcentaje_supervision,
    multiplicador_hora_extra: (snap && snap.multiplicador_hora_extra) ?? state.config.multiplicador_hora_extra,
    dias_normales_trabajados: Number(document.getElementById('liq-dias-normales').value || 0),
    feriados: Number(document.getElementById('liq-feriados').value || 0),
    sabados_feriados_trabajados: Number(document.getElementById('liq-sabados').value || 0),
    sabados_feriados_pagados_efectivo: Number(document.getElementById('liq-sabados-pagados').value || 0),
    horas_extras: Number(document.getElementById('liq-horas-extras').value || 0),
    turnos_noche: Number(document.getElementById('liq-turnos-noche').value || 0),
    asistencia_perfecta: document.getElementById('liq-asistencia').checked,
    supervision: document.getElementById('liq-supervision').checked,
    combustible: getMoneyInput('liq-combustible'),
    telefono: getMoneyInput('liq-telefono'),
    transferencia: emp.registrado ? getMoneyInput('liq-transferencia') : 0,
    incluir_aguinaldo: incluirAguinaldo,
    aguinaldo_monto: incluirAguinaldo && aguinaldoRaw !== '' ? parseMoney(aguinaldoRaw) : null,
    adelantos_lista: state.liq.adelantos_lista,
    foto_planilla: state.liq.foto_planilla,
    dias_planilla: state.liq.dias_planilla,
    notas: document.getElementById('liq-notas').value.trim(),
  };
}

// Local instant calculation matching rrhh_calc.py to the exact peso
function computeLocalPreview(payload, cat, emp, cfg) {
  const tipo = payload.tipo_calculo || cat.tipo_calculo || 'planta';
  const sueldoBasico = payload.sueldo_basico !== undefined ? Number(payload.sueldo_basico) : Number(cat.sueldo_basico || 0);
  const valorSabado = payload.valor_sabado !== undefined ? Number(payload.valor_sabado) : Number(cat.valor_sabado || 0);
  const diasBase = Number(payload.dias_normales_base || cfg.dias_normales_mes || 22);
  const horasDiarias = Number(payload.horas_diarias || cat.horas_diarias || cfg.horas_diarias_planta || 9);
  const valorNoche = Number(payload.valor_turno_noche ?? cfg.valor_turno_noche ?? 15000);
  const pctAsis = Number(payload.porcentaje_asistencia ?? cfg.porcentaje_asistencia_perfecta ?? 10);
  const pctSup = Number(payload.porcentaje_supervision ?? cfg.porcentaje_supervision ?? 15);
  const multExtra = Number(payload.multiplicador_hora_extra ?? cfg.multiplicador_hora_extra ?? 2);

  const valorDiaExact = diasBase > 0 ? sueldoBasico / diasBase : 0;
  const valorHoraNormalExact = horasDiarias > 0 ? valorDiaExact / horasDiarias : 0;
  const valorHoraExtraExact = valorHoraNormalExact * multExtra;

  const importeAguinaldo = payload.incluir_aguinaldo
    ? (payload.aguinaldo_monto !== null ? Math.round(payload.aguinaldo_monto) : Math.round(sueldoBasico / 2))
    : 0;

  const importeSabados = Math.round(payload.sabados_feriados_trabajados * valorSabado);
  const importeSabadosPagados = Math.round(payload.sabados_feriados_pagados_efectivo * valorSabado);

  let importeDiasNormales = 0;
  let importeFeriados = 0;
  let importeHorasExtras = 0;
  let importeTurnosNoche = 0;
  let importeAsistencia = 0;
  let importeSupervision = 0;
  let combustible = 0;
  let telefono = 0;
  let subtotal = 0;

  if (tipo === 'planta') {
    importeDiasNormales = Math.round(payload.dias_normales_trabajados * valorDiaExact);
    importeFeriados = Math.round(payload.feriados * valorDiaExact);
    importeHorasExtras = Math.round(payload.horas_extras * valorHoraExtraExact);
    importeTurnosNoche = Math.round(payload.turnos_noche * valorNoche);
    importeAsistencia = payload.asistencia_perfecta ? Math.round(sueldoBasico * pctAsis / 100) : 0;
    importeSupervision = payload.supervision ? Math.round(sueldoBasico * pctSup / 100) : 0;
    subtotal = importeDiasNormales + importeSabados + importeFeriados + importeAguinaldo +
      importeHorasExtras + importeTurnosNoche + importeAsistencia + importeSupervision;
  } else if (tipo === 'encargado') {
    importeDiasNormales = Math.round(sueldoBasico);
    combustible = Math.round(payload.combustible || 0);
    telefono = Math.round(payload.telefono || 0);
    subtotal = importeDiasNormales + combustible + telefono + importeSabados + importeAguinaldo;
  } else {
    importeDiasNormales = Math.round(sueldoBasico);
    subtotal = importeDiasNormales + importeSabados + importeAguinaldo;
  }

  const transferencia = emp.registrado ? Math.round(payload.transferencia || 0) : 0;
  const amounts = (payload.adelantos_lista || []).map(a => Math.round(Number(a.monto || 0))).filter(a => a > 0);
  const totalAdelantos = amounts.reduce((s, a) => s + a, 0);
  const adelantosLabel = amounts.length
    ? 'Adelantos: ' + amounts.map(a => fmtARS(a).replace('$ ', '$')).join(' + ')
    : 'Adelantos: $0';

  const totalDescuentos = transferencia + totalAdelantos + importeSabadosPagados;
  const totalAPagar = subtotal - totalDescuentos;

  return {
    tipo_calculo: tipo,
    empleado_nombre: emp.nombre,
    categoria_nombre: payload.categoria_nombre || cat.nombre,
    mes: payload.mes,
    sueldo_basico: Math.round(sueldoBasico),
    dias_normales_base: diasBase,
    horas_diarias: horasDiarias,
    valor_dia: Math.round(valorDiaExact),
    valor_sabado: Math.round(valorSabado),
    valor_adicional_feriado: Math.round(valorSabado),
    valor_hora_normal: Number(valorHoraNormalExact.toFixed(2)),
    valor_hora_extra: Number(valorHoraExtraExact.toFixed(2)),
    valor_turno_noche: Math.round(valorNoche),
    porcentaje_asistencia: pctAsis,
    porcentaje_supervision: pctSup,
    dias_normales_trabajados: payload.dias_normales_trabajados,
    sabados_feriados_trabajados: payload.sabados_feriados_trabajados,
    feriados: payload.feriados,
    horas_extras: payload.horas_extras,
    turnos_noche: payload.turnos_noche,
    asistencia_perfecta: payload.asistencia_perfecta,
    supervision: payload.supervision,
    combustible,
    telefono,
    importe_dias_normales: importeDiasNormales,
    importe_sabados_feriados: importeSabados,
    importe_sabados_ya_pagados: importeSabadosPagados,
    importe_feriados: importeFeriados,
    transferencia,
    importe_aguinaldo: importeAguinaldo,
    importe_horas_extras: importeHorasExtras,
    importe_turnos_noche: importeTurnosNoche,
    importe_asistencia: importeAsistencia,
    importe_supervision: importeSupervision,
    subtotal,
    adelantos_label: adelantosLabel,
    total_adelantos: totalAdelantos,
    total_descuentos: totalDescuentos,
    total_a_pagar: totalAPagar,
    notas: payload.notas,
  };
}

function updateLiveReceipt() {
  const { emp, cat } = getSelectedEmployeeAndCategory();
  if (!emp || !cat) return;
  const payload = collectLiqPayload();
  const c = computeLocalPreview(payload, cat, emp, state.config);

  const paper = document.getElementById('receipt-paper');
  const mesCorto = fmtMesCorto(c.mes);

  let topRowsHtml = '';
  if (c.tipo_calculo === 'planta') {
    const topRows = [
      ['Sueldo Básico', fmtARS(c.sueldo_basico), true],
      ['Días Normales', String(c.dias_normales_base), false],
      ['Horas Diarias', fmtNum(c.horas_diarias), false],
      ['Valor Día', fmtARS(c.valor_dia), false],
      ['Valor Día Sábado', fmtARS(c.valor_sabado), false],
      ['Valor Adicional Feriado Trabajado', fmtARS(c.valor_adicional_feriado), false],
      ['Valor Horas Normales', fmtARS(c.valor_hora_normal, 2), false],
      ['Valor Horas Extras (100%)', fmtARS(c.valor_hora_extra, 2), false],
    ];
    topRowsHtml = topRows.map((r, i) => `
      <tr class="${i % 2 === 1 ? 'r-zebra' : ''}">
        <td>${r[0]}</td>
        <td class="r-num">${r[2] ? `<strong>${r[1]}</strong>` : r[1]}</td>
      </tr>
    `).join('');
  } else {
    topRowsHtml = `
      <tr>
        <td>Sueldo Básico</td>
        <td class="r-num"><strong>${fmtARS(c.sueldo_basico)}</strong></td>
      </tr>
    `;
  }

  let bodyRows = [];
  const transfStr = c.transferencia > 0 ? fmtARS(c.transferencia) : '';
  const aguiQty = c.importe_aguinaldo > 0 ? 'Sí' : '';
  const aguiAmt = c.importe_aguinaldo > 0 ? fmtARS(c.importe_aguinaldo) : '';

  if (c.tipo_calculo === 'planta') {
    const nocheLbl = fmtARS(c.valor_turno_noche).replace('$ ', '$');
    bodyRows = [
      ['Días Normales Trabajados', String(c.dias_normales_trabajados), fmtARS(c.importe_dias_normales)],
      ['Sábados y Feriados Trabajados', String(c.sabados_feriados_trabajados), fmtARS(c.importe_sabados_feriados)],
      ['Feriados', String(c.feriados), fmtARS(c.importe_feriados)],
      ['Transferencia', transfStr, ''],
      ['Aguinaldo', aguiQty, aguiAmt],
      ['Horas Extras Trabajadas', fmtNum(c.horas_extras), fmtARS(c.importe_horas_extras)],
      [`${nocheLbl} por Turno Noche`, String(c.turnos_noche), fmtARS(c.importe_turnos_noche)],
      [`Asistencia Perfecta (${fmtNum(c.porcentaje_asistencia)}% Básico)`, c.asistencia_perfecta ? 'Sí' : 'No', fmtARS(c.importe_asistencia)],
      [`Tareas de Supervisión (${fmtNum(c.porcentaje_supervision)}% Básico)`, c.supervision ? 'Sí' : 'No', fmtARS(c.importe_supervision)],
    ];
  } else if (c.tipo_calculo === 'encargado') {
    bodyRows = [
      ['Sueldo Mensual', '', fmtARS(c.importe_dias_normales)],
      ['Combustible', '', fmtARS(c.combustible)],
      ['Teléfono', '', fmtARS(c.telefono)],
      ['Transferencia', transfStr, ''],
      ['Aguinaldo', aguiQty, aguiAmt],
    ];
  } else {
    bodyRows = [
      ['Sueldo Mensual', '', fmtARS(c.importe_dias_normales)],
      ['Transferencia', transfStr, ''],
      ['Aguinaldo', aguiQty, aguiAmt],
    ];
  }

  const bodyRowsHtml = bodyRows.map((r, i) => `
    <tr class="${i % 2 === 1 ? 'r-zebra' : ''}">
      <td>${r[0]}</td>
      <td class="${r[1].startsWith('$') ? 'r-num' : 'r-center'}">${r[1]}</td>
      <td class="r-num">${r[2]}</td>
    </tr>
  `).join('');

  const descParts = [];
  if (c.transferencia > 0) descParts.push(`Transferencia: ${fmtARS(c.transferencia)}`);
  if (c.total_adelantos > 0) descParts.push(`Adelantos: ${fmtARS(c.total_adelantos)}`);
  if (c.importe_sabados_ya_pagados > 0) descParts.push(`Sáb./Fer. pagados: ${fmtARS(c.importe_sabados_ya_pagados)}`);
  const descHint = descParts.length ? `Detalle descuentos: ${descParts.join(' | ')}` : '';
  const descDisplay = c.total_descuentos > 0 ? fmtARS(-c.total_descuentos) : '$ 0';

  paper.innerHTML = `
    <div class="receipt-brand">DAO SRL — RESUMEN DE SUELDO</div>
    <table class="receipt-table">
      <thead>
        <tr>
          <th class="r-head-emp">${escapeHtml(c.empleado_nombre)}</th>
          <th class="r-head-cat">${escapeHtml(c.categoria_nombre)}</th>
        </tr>
      </thead>
      <tbody>${topRowsHtml}</tbody>
    </table>

    <table class="receipt-table">
      <thead>
        <tr>
          <th class="r-head-mes">Total Sueldos ${escapeHtml(mesCorto)}</th>
          <th class="r-head-mes"></th>
          <th class="r-head-mes r-num">Importe</th>
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
        <tr class="r-subtotal">
          <td colspan="2">Sub-Total</td>
          <td class="r-num">${fmtARS(c.subtotal)}</td>
        </tr>
        <tr class="r-spacer"><td colspan="3"></td></tr>
        <tr class="r-descuentos">
          <td colspan="2">${escapeHtml(c.adelantos_label)}</td>
          <td class="r-num">${descDisplay}</td>
        </tr>
        ${descHint ? `<tr><td colspan="3" class="r-desc-hint">${escapeHtml(descHint)}</td></tr>` : ''}
        <tr class="r-spacer"><td colspan="3"></td></tr>
        <tr class="r-total">
          <td colspan="2">Total</td>
          <td class="r-num">${fmtARS(c.total_a_pagar)}</td>
        </tr>
      </tbody>
    </table>
    ${c.notas ? `<div style="margin-top:10px; font-size:11.5px; color:#475569; font-style:italic;">Observaciones: ${escapeHtml(c.notas)}</div>` : ''}
  `;
}

async function saveLiquidacion(downloadPdfAfter = false) {
  const { emp } = getSelectedEmployeeAndCategory();
  if (!emp) {
    showToast('Seleccioná un empleado primero', 'error');
    return;
  }

  // Mandatory confirmation check for doubtful days flagged with "?"
  const pendientes = (state.liq.dias_planilla || []).filter(d => d.dudoso);
  if (pendientes.length > 0) {
    const diasNums = pendientes.map(d => d.dia).join(', ');
    showToast(`Tenés ${pendientes.length} día(s) dudoso(s) sin confirmar (días: ${diasNums}). Revisalos y tocá "✓ Confirmar OK" antes de guardar.`, 'error');
    const firstDudoso = document.querySelector('#planilla-calendar-inline .cal-cell-dudoso');
    if (firstDudoso) firstDudoso.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const payload = collectLiqPayload();
  try {
    const res = await apiFetch('/api/rrhh/liquidaciones', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    state.liq.id = res.liquidacion.id;
    const statusBadge = document.getElementById('liq-status-badge');
    statusBadge.className = 'status-pill status-saved';
    statusBadge.textContent = '✓ Guardada';
    document.getElementById('btn-preview-pdf').disabled = false;
    showToast(`Liquidación de ${emp.nombre} guardada correctamente`, 'success');

    if (downloadPdfAfter && state.liq.id) {
      window.location.href = `/api/rrhh/liquidaciones/${state.liq.id}/pdf`;
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// --- ASYNC JOB POLLER (prevents HTTP 504 timeouts behind Nginx) ---
async function pollScanJob(jobId, loadingEl, baseMsg) {
  const startTime = Date.now();
  const maxWaitMs = 180000; // 3 minutes max
  while (Date.now() - startTime < maxWaitMs) {
    const elapsed = Math.round((Date.now() - startTime) / 1000);
    if (loadingEl) {
      const span = loadingEl.querySelector('span');
      if (span) span.textContent = `${baseMsg} (${elapsed}s)...`;
    }
    await new Promise(resolve => setTimeout(resolve, 1500));
    const statusData = await apiFetch(`/api/rrhh/scan-job/${encodeURIComponent(jobId)}`);
    if (statusData.status === 'done') {
      return statusData.result;
    }
    if (statusData.status === 'error') {
      throw new Error(statusData.error || 'Error al procesar con Gemini IA');
    }
  }
  throw new Error('La lectura tardó demasiado tiempo. Intentá nuevamente o cargá los datos manualmente.');
}

// --- AI PHOTO SCANNER ---
async function handlePlanillaPhotoUpload(file) {
  if (!file) return;
  const loading = document.getElementById('scanner-loading');
  const alertBox = document.getElementById('scanner-alert');
  alertBox.className = 'alert-box hidden';
  loading.classList.remove('hidden');

  const formData = new FormData();
  formData.append('file', file);
  formData.append('mes', document.getElementById('liq-mes').value);

  try {
    let res = await apiFetch('/api/rrhh/scan-planilla', {
      method: 'POST',
      body: formData,
    });
    if (res && res.async && res.job_id) {
      res = await pollScanJob(res.job_id, loading, 'Leyendo planilla manuscrita con Gemini IA');
    }

    const currentMes = document.getElementById('liq-mes').value;
    const currentEmpId = Number(document.getElementById('liq-empleado').value);
    const detectedMesYYYYMM = parseDetectedMesToYYYYMM(res.mes_detectado, currentMes);

    let autoSwitchedParts = [];
    let needsContextReload = false;

    if (detectedMesYYYYMM && detectedMesYYYYMM !== currentMes) {
      document.getElementById('liq-mes').value = detectedMesYYYYMM;
      state.liq.mes = detectedMesYYYYMM;
      autoSwitchedParts.push(`Mes cambiado a ${fmtMesLargo(detectedMesYYYYMM)}`);
      needsContextReload = true;
    }

    if (res.matched_empleado_id && res.matched_empleado_id !== currentEmpId) {
      const matched = state.empleados.find(e => e.id === res.matched_empleado_id);
      if (matched) {
        document.getElementById('liq-empleado').value = String(matched.id);
        state.liq.empleado_id = matched.id;
        autoSwitchedParts.push(`Empleado cambiado a ${matched.nombre}`);
        needsContextReload = true;
      }
    }

    // If month or employee auto-switched, load that month's advances & historical scale first
    if (needsContextReload) {
      await loadLiquidacionEditor();
    }

    // Now apply the freshly scanned photo & attendance numbers on top
    state.liq.foto_planilla = res.foto_url || '';
    state.liq.photoRotation = 0;
    state.liq.dias_planilla = syncDiasWithMonthCalendar(
      document.getElementById('liq-mes').value,
      res.dias || []
    );

    recalcFromEditedDias();
    renderScannerSectionFromState(res);

    const dudososDias = (state.liq.dias_planilla || []).filter(d => d.dudoso);
    const dudososCount = dudososDias.length;
    const switchMsg = autoSwitchedParts.length ? ` (${autoSwitchedParts.join(' · ')})` : '';
    alertBox.className = dudososCount > 0 ? 'alert-box alert-warning' : 'alert-box alert-success';
    alertBox.innerHTML = dudososCount > 0
      ? `⚠️ Planilla leída${escapeHtml(switchMsg)}. Hay <strong>${dudososCount} día(s) dudoso(s)</strong> sin confirmar (días: ${dudososDias.map(d => d.dia).join(', ')}). Revisalos y tocá <strong>✓ Confirmar OK</strong> o corregilos antes de guardar.`
      : `✅ Planilla leída con éxito: <strong>${escapeHtml(res.empleado_detectado || '')} — ${escapeHtml(res.mes_detectado || '')}</strong>${escapeHtml(switchMsg)}. Verificá los valores y guardá.`;

    showToast('Planilla escaneada y aplicada automáticamente', 'success');
  } catch (err) {
    alertBox.className = 'alert-box alert-danger';
    alertBox.innerHTML = `❌ ${escapeHtml(err.message)}`;
    showToast(err.message, 'error');
  } finally {
    loading.classList.add('hidden');
  }
}

function switchToDetectedEmployee(empId) {
  // Keep scanned photo & days while switching employee
  const savedFoto = state.liq.foto_planilla;
  const savedDias = state.liq.dias_planilla;
  document.getElementById('liq-empleado').value = String(empId);
  loadLiquidacionEditor().then(() => {
    state.liq.foto_planilla = savedFoto;
    state.liq.dias_planilla = savedDias;
    recalcFromEditedDias();
    renderScannerSectionFromState();
  });
}

function applyResumenDiasToInputs(r) {
  if (!r) return;
  document.getElementById('liq-dias-normales').value = r.dias_normales_trabajados ?? 0;
  document.getElementById('liq-feriados').value = r.feriados ?? 0;
  document.getElementById('liq-sabados').value = r.sabados_feriados_trabajados ?? 0;
  document.getElementById('liq-sabados-pagados').value = r.sabados_feriados_pagados_efectivo ?? 0;
  state.liq.lastSabadosVal = Number(r.sabados_feriados_trabajados ?? 0);
  document.getElementById('liq-horas-extras').value = r.horas_extras ?? 0;
  document.getElementById('liq-turnos-noche').value = r.turnos_noche ?? 0;
  document.getElementById('liq-asistencia').checked = Boolean(r.asistencia_perfecta);
  updateLiveReceipt();
}

const DIAS_SEMANA_NOMBRES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

function syncDiasWithMonthCalendar(mesStr, rawDias = []) {
  if (!mesStr || !mesStr.includes('-')) return rawDias || [];
  const [y, m] = mesStr.split('-').map(Number);
  const numDays = new Date(y, m, 0).getDate();
  const byDay = new Map();
  for (const d of (rawDias || [])) {
    if (d && Number(d.dia) >= 1) byDay.set(Number(d.dia), d);
  }
  const result = [];
  for (let day = 1; day <= numDays; day++) {
    const jsDow = new Date(y, m - 1, day).getDay(); // 0=Sun, 1=Mon..6=Sat
    if (jsDow === 0) continue; // DAO sheet has Mon..Sat only
    const existing = byDay.get(day);
    const isSat = jsDow === 6;
    if (existing) {
      let estado = existing.estado || (isSat ? 'sabado_no_trabajado' : 'trabajado');
      if (isSat && !['sabado_trabajado', 'sabado_no_trabajado'].includes(estado)) {
        estado = estado === 'trabajado' ? 'sabado_trabajado' : 'sabado_no_trabajado';
      }
      const obsRaw = String(existing.observacion || '');
      const autoDudoso = Boolean(existing.dudoso) || /ambigu|dudos|tach/i.test(obsRaw);
      result.push({
        dia: day,
        dia_semana: DIAS_SEMANA_NOMBRES[jsDow],
        estado,
        horas_extras: Number(existing.horas_extras || 0),
        turno_noche: Boolean(existing.turno_noche),
        pagado_efectivo: Boolean(existing.pagado_efectivo),
        dudoso: autoDudoso,
        observacion: obsRaw,
      });
    } else {
      result.push({
        dia: day,
        dia_semana: DIAS_SEMANA_NOMBRES[jsDow],
        estado: isSat ? 'sabado_no_trabajado' : 'trabajado',
        horas_extras: 0,
        turno_noche: false,
        pagado_efectivo: false,
        dudoso: false,
        observacion: '',
      });
    }
  }
  return result;
}

function initBlankCalendarGrid() {
  const mes = document.getElementById('liq-mes').value;
  state.liq.dias_planilla = syncDiasWithMonthCalendar(mes, state.liq.dias_planilla || []);
  recalcFromEditedDias();
  renderScannerSectionFromState();
}

function buildPlanillaCalendarHtml() {
  const mes = document.getElementById('liq-mes').value;
  if (!mes || !mes.includes('-')) return '';
  const [y, m] = mes.split('-').map(Number);
  const numDays = new Date(y, m, 0).getDate();
  const { emp } = getSelectedEmployeeAndCategory();
  const empName = emp ? emp.nombre : '';

  // Ensure dias_planilla is aligned with all Mon..Sat of this month
  state.liq.dias_planilla = syncDiasWithMonthCalendar(mes, state.liq.dias_planilla || []);
  const indexByDay = new Map();
  state.liq.dias_planilla.forEach((d, i) => indexByDay.set(d.dia, i));

  // Build rows of 6 columns (Mon=0 .. Sat=5)
  const weeks = [];
  let row = [null, null, null, null, null, null];
  for (let day = 1; day <= numDays; day++) {
    const jsDow = new Date(y, m - 1, day).getDay();
    if (jsDow === 0) continue; // Sunday separates weeks
    const col = jsDow - 1; // 0=Mon .. 5=Sat
    if (col === 0 && row.some(x => x !== null)) {
      weeks.push(row);
      row = [null, null, null, null, null, null];
    }
    row[col] = day;
  }
  if (row.some(x => x !== null)) weeks.push(row);

  let cellsHtml = '';
  for (const wk of weeks) {
    for (let col = 0; col < 6; col++) {
      const day = wk[col];
      if (day === null) {
        cellsHtml += `<div class="cal-cell cal-cell-hatched"></div>`;
        continue;
      }
      const idx = indexByDay.get(day);
      const d = state.liq.dias_planilla[idx];
      const isSat = col === 5;
      const hsVal = Number(d.horas_extras || 0);
      const obsTitle = d.observacion ? `Lectura IA: ${d.observacion}` : `Día ${d.dia} (${d.dia_semana})`;

      let cellClasses = 'cal-cell';
      if (d.dudoso) cellClasses += ' cal-cell-dudoso';
      else if (d.estado === 'ausente') cellClasses += ' cal-cell-ausente';
      else if (d.estado === 'feriado' || d.estado === 'feriado_trabajado') cellClasses += ' cal-cell-feriado';
      else if (d.estado === 'sabado_trabajado') cellClasses += ' cal-cell-sab-ok';

      const confirmBoxHtml = d.dudoso ? `
        <div class="cal-confirm-box">
          ${d.observacion ? `<div class="cal-dudoso-reason">${escapeHtml(d.observacion)}</div>` : ''}
          <button type="button" class="cal-btn-confirm" onclick="confirmDiaDudoso(${idx})">✓ Confirmar OK</button>
        </div>
      ` : '';

      if (isSat) {
        const worked = d.estado === 'sabado_trabajado';
        cellsHtml += `
          <div class="${cellClasses}" title="${escapeHtml(obsTitle)}">
            <div class="cal-cell-top">
              <span class="cal-day-num">${d.dia}</span>
              ${d.dudoso ? `<span class="cal-dudoso-dot" title="${escapeHtml(obsTitle)}">?</span>` : '<span class="cal-sab-tag">SÁB</span>'}
            </div>
            <button type="button" class="cal-pill ${worked ? 'active-sab-si' : 'active-sab-no'}" onclick="toggleSabadoWorked(${idx})">
              ${worked ? '✓ Sí trab.' : '✕ No'}
            </button>
            ${worked ? `
              <button type="button" class="cal-pill ${d.pagado_efectivo ? 'active-pagado' : 'unpaid-warn'}" onclick="toggleDiaBool(${idx}, 'pagado_efectivo')" title="Marcar si ya se pagó en efectivo (P)">
                ${d.pagado_efectivo ? '✓ Pagado (P)' : 'Sin pagar'}
              </button>
              <div class="cal-hs-row">
                <span class="cal-hs-label">HS</span>
                <input type="number" step="0.5" min="0" class="cal-hs-input ${hsVal > 0 ? 'has-hs' : ''}" value="${hsVal > 0 ? hsVal : ''}" placeholder="" oninput="updateDiaHoras(${idx}, this)">
              </div>
            ` : ''}
            ${confirmBoxHtml}
          </div>
        `;
      } else {
        const isFerTrab = d.estado === 'feriado_trabajado';
        cellsHtml += `
          <div class="${cellClasses}" title="${escapeHtml(obsTitle)}">
            <div class="cal-cell-top">
              <span class="cal-day-num">${d.dia}</span>
              ${d.dudoso ? `<span class="cal-dudoso-dot" title="${escapeHtml(obsTitle)}">?</span>` : ''}
            </div>
            <select class="cal-estado-sel st-${d.estado}" onchange="updateDiaField(${idx}, 'estado', this.value)">
              <option value="trabajado" ${d.estado === 'trabajado' ? 'selected' : ''}>✓ Pres.</option>
              <option value="ausente" ${d.estado === 'ausente' ? 'selected' : ''}>✕ Aus.</option>
              <option value="feriado" ${d.estado === 'feriado' ? 'selected' : ''}>Feriado</option>
              <option value="feriado_trabajado" ${d.estado === 'feriado_trabajado' ? 'selected' : ''}>Fer. Trab.</option>
            </select>
            <div class="cal-hs-row">
              <span class="cal-hs-label">HS</span>
              <input type="number" step="0.5" min="0" class="cal-hs-input ${hsVal > 0 ? 'has-hs' : ''}" value="${hsVal > 0 ? hsVal : ''}" placeholder="" oninput="updateDiaHoras(${idx}, this)">
            </div>
            <div class="cal-pills-row">
              <button type="button" class="cal-pill ${d.turno_noche ? 'active-noche' : 'noche-off'}" onclick="toggleDiaBool(${idx}, 'turno_noche')" title="Turno Noche">
                ${d.turno_noche ? '🌙 NOCHE' : '🌙'}
              </button>
              ${isFerTrab ? `<button type="button" class="cal-pill ${d.pagado_efectivo ? 'active-pagado' : 'unpaid-warn'}" onclick="toggleDiaBool(${idx}, 'pagado_efectivo')" title="Feriado pagado en efectivo (P)">${d.pagado_efectivo ? '✓ P' : 'P?'}</button>` : ''}
            </div>
            ${confirmBoxHtml}
          </div>
        `;
      }
    }
  }

  return `
    <div class="planilla-sheet">
      <div class="planilla-sheet-banner">${escapeHtml(fmtMesLargo(mes))}</div>
      <div class="planilla-grid">
        <div class="planilla-dow">LUNES</div>
        <div class="planilla-dow">MARTES</div>
        <div class="planilla-dow">MIÉRCOLES</div>
        <div class="planilla-dow">JUEVES</div>
        <div class="planilla-dow">VIERNES</div>
        <div class="planilla-dow dow-sab">SÁBADO</div>
        ${cellsHtml}
      </div>
      <div class="planilla-sheet-footer">${escapeHtml(empName)}</div>
    </div>
  `;
}

function renderAllPlanillaCalendars() {
  const html = buildPlanillaCalendarHtml();
  const inlineEl = document.getElementById('planilla-calendar-inline');
  if (inlineEl) inlineEl.innerHTML = html;

  const modal = document.getElementById('compare-modal');
  if (modal && !modal.classList.contains('hidden')) {
    const modalEl = document.getElementById('planilla-calendar-modal');
    if (modalEl) modalEl.innerHTML = html;
    updateCompareTotalsBar();
  }
}

function updateCompareTotalsBar() {
  const bar = document.getElementById('compare-totals-bar');
  if (!bar) return;
  const dn = document.getElementById('liq-dias-normales').value;
  const fer = document.getElementById('liq-feriados').value;
  const sab = document.getElementById('liq-sabados').value;
  const sabP = document.getElementById('liq-sabados-pagados').value;
  const hs = document.getElementById('liq-horas-extras').value;
  const noche = document.getElementById('liq-turnos-noche').value;
  const asis = document.getElementById('liq-asistencia').checked ? 'Sí' : 'No';
  bar.innerHTML = `
    <span>Días Normales: <strong>${dn}</strong></span>
    <span>Feriados: <strong>${fer}</strong></span>
    <span>Sáb/Fer Trab.: <strong>${sab}</strong> (${sabP} pag.)</span>
    <span>Hs Extras: <strong>${fmtNum(hs)}</strong></span>
    <span>Turnos Noche: <strong>${noche}</strong></span>
    <span>Asist. Perfecta: <strong>${asis}</strong></span>
  `;
}

function openCompareModal() {
  const modal = document.getElementById('compare-modal');
  const photoImg = document.getElementById('compare-photo-img');
  photoImg.src = state.liq.foto_planilla || '';
  photoImg.parentElement.style.display = state.liq.foto_planilla ? 'flex' : 'none';
  resetComparePhotoView();
  modal.classList.remove('hidden');
  renderAllPlanillaCalendars();
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'rrhh-fullscreen', active: true }, window.location.origin);
    }
  } catch (_) {}
}

function zoomComparePhoto(delta) {
  const next = Math.min(3.5, Math.max(0.8, Number(((state.liq.photoZoom || 1) + delta).toFixed(2))));
  state.liq.photoZoom = next;
  if (next <= 1) {
    state.liq.photoPanX = 0;
    state.liq.photoPanY = 0;
  }
  applyPhotoRotation();
}

function resetComparePhotoView() {
  state.liq.photoZoom = 1;
  state.liq.photoPanX = 0;
  state.liq.photoPanY = 0;
  applyPhotoRotation();
}

function closeCompareModal() {
  document.getElementById('compare-modal').classList.add('hidden');
  renderAllPlanillaCalendars();
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'rrhh-fullscreen', active: false }, window.location.origin);
    }
  } catch (_) {}
}

function renderScannerSectionFromState(scanMeta = null) {
  const wrap = document.getElementById('scanner-results-wrap');
  const alertBox = document.getElementById('scanner-alert');
  if (!scanMeta) alertBox.className = 'alert-box hidden';

  if (!state.liq.foto_planilla && (!state.liq.dias_planilla || !state.liq.dias_planilla.length)) {
    wrap.classList.add('hidden');
    return;
  }

  wrap.classList.remove('hidden');
  const img = document.getElementById('scanner-photo-img');
  img.src = state.liq.foto_planilla || '';
  img.parentElement.parentElement.style.display = state.liq.foto_planilla ? 'block' : 'none';
  const compareBtn = document.getElementById('btn-open-compare-modal');
  if (compareBtn) compareBtn.classList.toggle('hidden', !state.liq.foto_planilla);

  const metaEl = document.getElementById('scanner-detected-info');
  if (scanMeta) {
    metaEl.innerHTML = `
      <div><strong>Empleado en hoja:</strong> ${escapeHtml(scanMeta.empleado_detectado || '—')}</div>
      <div><strong>Mes en hoja:</strong> ${escapeHtml(scanMeta.mes_detectado || '—')}</div>
      ${scanMeta.observaciones_generales ? `<div style="margin-top:4px; color:#fde68a;">${escapeHtml(scanMeta.observaciones_generales)}</div>` : ''}
    `;
  } else {
    metaEl.innerHTML = `<div><strong>Planilla del mes cargada</strong> (${state.liq.dias_planilla.length} días)</div>`;
  }

  renderAllPlanillaCalendars();
}

function confirmDiaDudoso(idx) {
  const d = state.liq.dias_planilla[idx];
  if (!d) return;
  d.dudoso = false;
  renderAllPlanillaCalendars();
  updateScannerPendingAlert();
}

function updateScannerPendingAlert() {
  const alertBox = document.getElementById('scanner-alert');
  if (!alertBox || alertBox.classList.contains('hidden')) return;
  const pendientes = (state.liq.dias_planilla || []).filter(d => d.dudoso);
  if (pendientes.length === 0) {
    alertBox.className = 'alert-box alert-success';
    alertBox.innerHTML = '✅ Todos los días dudosos fueron confirmados. Ya podés guardar la liquidación.';
  } else {
    const diasNums = pendientes.map(d => d.dia).join(', ');
    alertBox.className = 'alert-box alert-warning';
    alertBox.innerHTML = `⚠️ Hay <strong>${pendientes.length} día(s) dudoso(s)</strong> sin confirmar (días: ${diasNums}). Revisalos y tocá <strong>✓ Confirmar OK</strong> o corregilos antes de guardar.`;
  }
}

function toggleSabadoWorked(idx) {
  const d = state.liq.dias_planilla[idx];
  if (!d) return;
  if (d.estado === 'sabado_trabajado') {
    d.estado = 'sabado_no_trabajado';
    d.pagado_efectivo = false;
  } else {
    d.estado = 'sabado_trabajado';
    d.pagado_efectivo = true; // Default to paid (P) when toggling Saturday worked
  }
  d.dudoso = false;
  recalcFromEditedDias();
  renderAllPlanillaCalendars();
  updateScannerPendingAlert();
}

function toggleDiaBool(idx, field) {
  const d = state.liq.dias_planilla[idx];
  if (!d) return;
  d[field] = !d[field];
  d.dudoso = false;
  recalcFromEditedDias();
  renderAllPlanillaCalendars();
  updateScannerPendingAlert();
}

function updateDiaHoras(idx, inputEl) {
  const d = state.liq.dias_planilla[idx];
  if (!d) return;
  const val = Number(inputEl.value || 0);
  d.horas_extras = val > 0 ? val : 0;
  const wasDudoso = d.dudoso;
  d.dudoso = false;
  inputEl.classList.toggle('has-hs', d.horas_extras > 0);
  recalcFromEditedDias();
  updateCompareTotalsBar();
  if (wasDudoso) {
    renderAllPlanillaCalendars();
    updateScannerPendingAlert();
  }
}

function updateDiaField(idx, field, value) {
  const d = state.liq.dias_planilla[idx];
  if (!d) return;
  d[field] = value;
  if (field === 'estado') {
    if (value === 'feriado_trabajado') d.pagado_efectivo = true;
    else if (value !== 'sabado_trabajado') d.pagado_efectivo = false;
  }
  d.dudoso = false;
  recalcFromEditedDias();
  renderAllPlanillaCalendars();
  updateScannerPendingAlert();
}

function recalcFromEditedDias() {
  const dias = state.liq.dias_planilla || [];
  let normales = 0, feriados = 0, sabTrab = 0, sabPag = 0, hsExtras = 0, noches = 0, ausencias = 0;
  for (const d of dias) {
    if (d.estado === 'trabajado') normales++;
    else if (d.estado === 'ausente') ausencias++;
    else if (d.estado === 'feriado') feriados++;
    else if (d.estado === 'feriado_trabajado') {
      feriados++;
      sabTrab++;
      if (d.pagado_efectivo) sabPag++;
    } else if (d.estado === 'sabado_trabajado') {
      sabTrab++;
      if (d.pagado_efectivo) sabPag++;
    }
    if (Number(d.horas_extras) > 0) hsExtras += Number(d.horas_extras);
    if (d.turno_noche) noches++;
  }
  hsExtras = Math.round(hsExtras * 100) / 100;
  applyResumenDiasToInputs({
    dias_normales_trabajados: normales,
    feriados,
    sabados_feriados_trabajados: sabTrab,
    sabados_feriados_pagados_efectivo: sabPag,
    horas_extras: hsExtras,
    turnos_noche: noches,
    asistencia_perfecta: ausencias === 0,
  });
}

// =========================================================================
// 3. ADELANTOS
// =========================================================================
async function loadAdelantos() {
  const today = new Date().toISOString().slice(0, 10);
  const adFecha = document.getElementById('ad-fecha');
  const adMes = document.getElementById('ad-mes');
  if (!adFecha.value) adFecha.value = today;
  if (!adMes.value) adMes.value = today.slice(0, 7);

  const filterMes = document.getElementById('ad-filter-mes').value;
  const filterEmp = document.getElementById('ad-filter-emp').value;
  const params = new URLSearchParams();
  if (filterMes) params.set('mes', filterMes);
  if (filterEmp) params.set('empleado_id', filterEmp);

  try {
    const items = await apiFetch(`/api/rrhh/adelantos?${params.toString()}`);
    state.adelantos = items;
    const total = items.reduce((s, a) => s + Number(a.monto || 0), 0);
    document.getElementById('ad-total-filtrado').textContent = fmtARS(total);

    const tbody = document.getElementById('adelantos-tbody');
    if (!items.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">No hay adelantos registrados para este filtro.</td></tr>';
    } else {
      tbody.innerHTML = items.map(a => {
        const esTransf = a.forma_pago === 'transferencia';
        const pagoBadge = esTransf
          ? '<span class="badge badge-info">Transferencia</span>'
          : '<span class="badge badge-muted">Efectivo</span>';
        const pdfLink = a.comprobante_url
          ? `<a class="btn btn-secondary btn-sm" href="${escapeHtml(a.comprobante_url)}" target="_blank" rel="noopener" title="Ver comprobante adjunto">📎 PDF</a>`
          : '';
        return `
        <tr>
          <td>${escapeHtml(a.fecha)}</td>
          <td>${fmtMesCorto(a.mes)}</td>
          <td><strong>${escapeHtml(a.empleado_nombre)}</strong></td>
          <td>${pagoBadge}</td>
          <td class="text-muted">${escapeHtml(a.nota || '—')}</td>
          <td class="num"><strong style="color:#f87171;">${fmtARS(a.monto)}</strong></td>
          <td>
            <div class="actions-cell">
              ${pdfLink}
              <button type="button" class="btn btn-danger btn-sm" onclick="deleteAdelanto(${a.id})">✕</button>
            </div>
          </td>
        </tr>
      `;
      }).join('');
    }
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function clearAdelantoComprobante() {
  document.getElementById('ad-comprobante-url').value = '';
  document.getElementById('ad-attached-badge').classList.add('hidden');
  document.getElementById('adelanto-scan-alert').className = 'alert-box hidden';
}

async function handleAdelantoComprobanteUpload(file) {
  if (!file) return;
  const loading = document.getElementById('adelanto-scan-loading');
  const alertBox = document.getElementById('adelanto-scan-alert');
  alertBox.className = 'alert-box hidden';
  loading.classList.remove('hidden');

  const formData = new FormData();
  formData.append('file', file);

  try {
    let res = await apiFetch('/api/rrhh/adelantos/scan-comprobante', {
      method: 'POST',
      body: formData,
    });
    if (res && res.async && res.job_id) {
      res = await pollScanJob(res.job_id, loading, 'Leyendo comprobante con Gemini IA');
    }

    if (res.empleado_id_sugerido) {
      document.getElementById('ad-empleado').value = String(res.empleado_id_sugerido);
    }
    if (res.fecha) {
      document.getElementById('ad-fecha').value = res.fecha;
    }
    if (res.mes) {
      document.getElementById('ad-mes').value = res.mes;
    }
    if (res.monto > 0) {
      setMoneyInput('ad-monto', res.monto);
    }
    document.getElementById('ad-forma-pago').value = 'transferencia';
    if (res.nota_sugerida) {
      document.getElementById('ad-nota').value = res.nota_sugerida;
    }
    if (res.comprobante_url) {
      document.getElementById('ad-comprobante-url').value = res.comprobante_url;
      document.getElementById('ad-attached-name').textContent = `📎 ${res.comprobante_nombre || 'Comprobante adjunto'}`;
      document.getElementById('ad-attached-badge').classList.remove('hidden');
    }

    const matchedEmp = state.empleados.find(e => e.id === res.empleado_id_sugerido);
    if (matchedEmp) {
      alertBox.className = 'alert-box alert-success';
      alertBox.innerHTML = `✅ Comprobante leído: <strong>${escapeHtml(matchedEmp.nombre)}</strong> — <strong>${fmtARS(res.monto)}</strong> (${escapeHtml(res.fecha || 'sin fecha')}). Verificá los campos y tocá <strong>Registrar Adelanto</strong>.`;
    } else {
      alertBox.className = 'alert-box alert-warning';
      alertBox.innerHTML = `⚠️ Se leyó destinatario <strong>"${escapeHtml(res.destinatario_detectado || 'desconocido')}"</strong> por <strong>${fmtARS(res.monto)}</strong>, pero no coincidió automáticamente con un empleado. Seleccionalo arriba y guardá.`;
    }
    showToast('Comprobante leído y autocompletado', 'success');
  } catch (err) {
    alertBox.className = 'alert-box alert-danger';
    alertBox.innerHTML = `❌ ${escapeHtml(err.message)}`;
    showToast(err.message, 'error');
  } finally {
    loading.classList.add('hidden');
  }
}

async function deleteAdelanto(id) {
  if (!confirm('¿Eliminar este adelanto?')) return;
  try {
    await apiFetch(`/api/rrhh/adelantos/${id}`, { method: 'DELETE' });
    showToast('Adelanto eliminado', 'success');
    loadAdelantos();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// =========================================================================
// 4. EMPLEADOS
// =========================================================================
function renderEmpleadosTable() {
  const tbody = document.getElementById('empleados-tbody');
  if (!state.empleados.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">No hay empleados cargados todavía.</td></tr>';
    return;
  }
  const curMes = document.getElementById('liq-mes').value || new Date().toISOString().slice(0, 7);
  tbody.innerHTML = state.empleados.map(e => `
    <tr style="${e.activo === false ? 'opacity:0.5;' : ''}">
      <td><strong>${escapeHtml(e.nombre)}</strong> ${e.activo === false ? '<span class="badge badge-muted">Inactivo</span>' : ''}</td>
      <td>${escapeHtml(e.categoria_nombre)}</td>
      <td>${tipoLabel(e.tipo_calculo)}</td>
      <td>${e.registrado ? '<span class="badge badge-info">En Blanco</span>' : '<span class="badge badge-muted">En Negro</span>'}</td>
      <td>${e.cobra_supervision ? '<span class="badge badge-gold">Sí (15%)</span>' : 'No'}</td>
      <td class="num">${fmtARS(e.sueldo_basico)}</td>
      <td>
        <div class="actions-cell">
          <button type="button" class="btn btn-primary btn-sm" onclick="goLiquidar(${e.id}, '${curMes}')">Liquidar</button>
          <button type="button" class="btn btn-secondary btn-sm" onclick="editEmpleado(${e.id})">Editar</button>
          <button type="button" class="btn btn-danger btn-sm" onclick="deleteEmpleado(${e.id}, '${escapeHtml(e.nombre)}')">✕</button>
        </div>
      </td>
    </tr>
  `).join('');
}

function editEmpleado(id) {
  const e = state.empleados.find(x => x.id === id);
  if (!e) return;
  document.getElementById('emp-id').value = e.id;
  document.getElementById('emp-nombre').value = e.nombre;
  document.getElementById('emp-categoria').value = e.categoria_id;
  document.getElementById('emp-registrado').checked = Boolean(e.registrado);
  document.getElementById('emp-supervision').checked = Boolean(e.cobra_supervision);
  document.getElementById('emp-activo').checked = e.activo !== false;
  document.getElementById('emp-form-title').textContent = `Editar Empleado: ${e.nombre}`;
  document.getElementById('btn-emp-submit').textContent = 'Guardar Cambios';
  document.getElementById('btn-emp-cancel').classList.remove('hidden');
}

function resetEmpleadoForm() {
  document.getElementById('form-empleado').reset();
  document.getElementById('emp-id').value = '';
  document.getElementById('emp-activo').checked = true;
  document.getElementById('emp-form-title').textContent = 'Nuevo Empleado';
  document.getElementById('btn-emp-submit').textContent = 'Guardar Empleado';
  document.getElementById('btn-emp-cancel').classList.add('hidden');
}

async function deleteEmpleado(id, nombre) {
  if (!confirm(`¿Seguro que querés eliminar a ${nombre}?`)) return;
  try {
    await apiFetch(`/api/rrhh/empleados/${id}`, { method: 'DELETE' });
    await refreshCoreData();
    renderEmpleadosTable();
    showToast('Empleado eliminado', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// =========================================================================
// 5. CATEGORIAS
// =========================================================================
function renderCategoriasTable() {
  const tbody = document.getElementById('categorias-tbody');
  const diasBase = Number(state.config.dias_normales_mes || 22);
  const multExtra = Number(state.config.multiplicador_hora_extra || 2);

  tbody.innerHTML = state.categorias.map(c => {
    const valDia = c.sueldo_basico / diasBase;
    const hsDia = Number(c.horas_diarias || 9);
    const valExtra = (valDia / hsDia) * multExtra;
    return `
      <tr>
        <td><strong>${escapeHtml(c.nombre)}</strong></td>
        <td>${tipoLabel(c.tipo_calculo)}</td>
        <td class="num"><strong>${fmtARS(c.sueldo_basico)}</strong></td>
        <td class="num">${c.valor_sabado > 0 ? fmtARS(c.valor_sabado) : '—'}</td>
        <td class="num">${c.tipo_calculo === 'planta' ? fmtARS(valDia) : '—'}</td>
        <td class="num">${c.tipo_calculo === 'planta' ? fmtARS(valExtra, 2) : '—'}</td>
        <td>
          <div class="actions-cell">
            <button type="button" class="btn btn-secondary btn-sm" onclick="editCategoria(${c.id})">Editar</button>
            <button type="button" class="btn btn-danger btn-sm" onclick="deleteCategoria(${c.id}, '${escapeHtml(c.nombre)}')">✕</button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function editCategoria(id) {
  const c = state.categorias.find(x => x.id === id);
  if (!c) return;
  document.getElementById('cat-id').value = c.id;
  document.getElementById('cat-nombre').value = c.nombre;
  document.getElementById('cat-tipo').value = c.tipo_calculo || 'planta';
  setMoneyInput('cat-basico', c.sueldo_basico);
  setMoneyInput('cat-sabado', c.valor_sabado || 0);
  document.getElementById('cat-horas').value = c.horas_diarias || 9;
  document.getElementById('cat-form-title').textContent = `Editar Categoría: ${c.nombre}`;
  document.getElementById('btn-cat-submit').textContent = 'Guardar Cambios';
  document.getElementById('btn-cat-cancel').classList.remove('hidden');
}

function resetCategoriaForm() {
  document.getElementById('form-categoria').reset();
  document.getElementById('cat-id').value = '';
  document.getElementById('cat-horas').value = 9;
  setMoneyInput('cat-sabado', 0);
  document.getElementById('cat-form-title').textContent = 'Nueva Categoría';
  document.getElementById('btn-cat-submit').textContent = 'Guardar Categoría';
  document.getElementById('btn-cat-cancel').classList.add('hidden');
}

async function deleteCategoria(id, nombre) {
  if (!confirm(`¿Seguro que querés eliminar la categoría "${nombre}"?`)) return;
  try {
    await apiFetch(`/api/rrhh/categorias/${id}`, { method: 'DELETE' });
    await refreshCoreData();
    renderCategoriasTable();
    showToast('Categoría eliminada', 'success');
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// =========================================================================
// 6. CONFIGURACION
// =========================================================================
function populateConfigForm() {
  const c = state.config;
  setMoneyInput('cfg-turno-noche', c.valor_turno_noche ?? 15000);
  document.getElementById('cfg-dias-mes').value = c.dias_normales_mes ?? 22;
  document.getElementById('cfg-horas-dia').value = c.horas_diarias_planta ?? 9;
  document.getElementById('cfg-mult-extra').value = c.multiplicador_hora_extra ?? 2;
  document.getElementById('cfg-pct-asis').value = c.porcentaje_asistencia_perfecta ?? 10;
  document.getElementById('cfg-pct-sup').value = c.porcentaje_supervision ?? 15;
  document.getElementById('cfg-gemini-key').value = c.gemini_api_key || '';
  document.getElementById('cfg-gemini-model').value = c.gemini_model || 'auto';
  document.getElementById('cfg-key-status').textContent = c.has_gemini_key
    ? '✅ Clave configurada y lista para leer fotos de planillas.'
    : '⚠️ Todavía no cargaste la API Key de Gemini (necesaria solo para leer fotos automáticamente).';
}

// --- PHOTO MODAL & ROTATION ---
function applyPhotoRotation() {
  const deg = state.liq.photoRotation || 0;
  const zoom = state.liq.photoZoom || 1;
  const px = state.liq.photoPanX || 0;
  const py = state.liq.photoPanY || 0;
  const thumb = document.getElementById('scanner-photo-img');
  const modalImg = document.getElementById('photo-modal-img');
  const compareImg = document.getElementById('compare-photo-img');
  if (thumb) thumb.style.transform = `rotate(${deg}deg)`;
  if (modalImg) modalImg.style.transform = `rotate(${deg}deg)`;
  if (compareImg) {
    compareImg.style.transform = `translate(${px}px, ${py}px) scale(${zoom}) rotate(${deg}deg)`;
  }
  const zLbl = document.getElementById('compare-zoom-label');
  if (zLbl) zLbl.textContent = `${Math.round(zoom * 100)}%`;
}

function rotatePhotoPreview() {
  state.liq.photoRotation = ((state.liq.photoRotation || 0) + 90) % 360;
  applyPhotoRotation();
}

function openPhotoModal(src) {
  if (!src) return;
  document.getElementById('photo-modal-img').src = src;
  applyPhotoRotation();
  document.getElementById('photo-modal').classList.remove('hidden');
}
function closePhotoModal() {
  document.getElementById('photo-modal').classList.add('hidden');
}

// --- HISTORICAL SCALES (CATEGORIAS) ---
let histEscalasCache = [];
let editingHistMes = null;

async function loadHistorialEscalas() {
  const mesInp = document.getElementById('hist-escala-mes');
  if (mesInp && !mesInp.value) mesInp.value = new Date().toISOString().slice(0, 7);
  const container = document.getElementById('historial-escalas-list');
  if (!container) return;
  try {
    const items = await apiFetch('/api/rrhh/escalas-historicas');
    histEscalasCache = items;
    if (!items.length) {
      container.innerHTML = '<p class="text-muted">Todavía no hay escalas históricas guardadas.</p>';
      return;
    }
    container.innerHTML = items.map(item => `
      <div class="hist-escala-item">
        <div class="hist-escala-header">
          <strong>${fmtMesLargo(item.mes)}</strong>
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="badge badge-muted">${item.categorias.length} categorías</span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="openHistEscalaEditor('${item.mes}')">Editar</button>
            <button type="button" class="btn btn-danger btn-sm" onclick="deleteHistEscala('${item.mes}')">✕</button>
          </div>
        </div>
        <div class="hist-escala-chips">
          ${item.categorias.map(c => `<span class="hist-escala-chip"><strong>${escapeHtml(c.nombre)}:</strong> ${fmtARS(c.sueldo_basico)}${Number(c.valor_sabado || 0) > 0 ? ` <small class="text-muted">(Sáb ${fmtARS(c.valor_sabado)})</small>` : ''}</span>`).join('')}
        </div>
      </div>
    `).join('');
  } catch (err) {
    container.innerHTML = `<p class="text-muted">No se pudo cargar el historial: ${escapeHtml(err.message)}</p>`;
  }
}

function openHistEscalaEditor(mes) {
  if (!mes) {
    showToast('Elegí un mes primero', 'error');
    return;
  }
  editingHistMes = mes;
  document.getElementById('hist-escala-mes').value = mes;
  const existing = histEscalasCache.find(x => x.mes === mes);
  const baseCats = existing ? existing.categorias : state.categorias;

  // Merge current categories with any saved values for this month
  const rows = state.categorias.map(cur => {
    const saved = baseCats.find(bc => bc.id === cur.id || bc.nombre === cur.nombre);
    return {
      ...cur,
      sueldo_basico: saved ? saved.sueldo_basico : cur.sueldo_basico,
      valor_sabado: saved ? saved.valor_sabado : cur.valor_sabado,
    };
  });

  document.getElementById('hist-editor-title').textContent =
    `Escala salarial de ${fmtMesLargo(mes)} (no modifica la escala vigente actual)`;

  const tbody = document.getElementById('hist-editor-tbody');
  tbody.innerHTML = rows.map(c => `
    <tr data-cat-id="${c.id}">
      <td><strong>${escapeHtml(c.nombre)}</strong> ${tipoLabel(c.tipo_calculo)}</td>
      <td style="min-width:150px;">
        <div class="currency-input-wrap">
          <span class="currency-prefix">$</span>
          <input type="text" inputmode="numeric" autocomplete="off" class="money-input hist-in-basico" value="${fmtThousands(c.sueldo_basico)}">
        </div>
      </td>
      <td style="min-width:130px;">
        <div class="currency-input-wrap">
          <span class="currency-prefix">$</span>
          <input type="text" inputmode="numeric" autocomplete="off" class="money-input hist-in-sabado" value="${fmtThousands(c.valor_sabado || 0)}">
        </div>
      </td>
    </tr>
  `).join('');

  attachMoneyInputFormatters();
  const ed = document.getElementById('hist-escala-editor');
  ed.classList.remove('hidden');
  ed.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function closeHistEscalaEditor() {
  editingHistMes = null;
  document.getElementById('hist-escala-editor').classList.add('hidden');
}

async function saveHistEscalaEditor() {
  if (!editingHistMes) return;
  const trs = Array.from(document.querySelectorAll('#hist-editor-tbody tr'));
  const categorias = trs.map(tr => {
    const catId = Number(tr.dataset.catId);
    const cur = state.categorias.find(c => c.id === catId);
    return {
      ...cur,
      sueldo_basico: parseMoney(tr.querySelector('.hist-in-basico').value),
      valor_sabado: parseMoney(tr.querySelector('.hist-in-sabado').value),
    };
  });

  try {
    await apiFetch('/api/rrhh/escalas-historicas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mes: editingHistMes, categorias }),
    });
    showToast(`Escala de ${fmtMesLargo(editingHistMes)} guardada correctamente`, 'success');
    closeHistEscalaEditor();
    loadHistorialEscalas();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function deleteHistEscala(mes) {
  if (!confirm(`¿Eliminar la escala guardada de ${fmtMesLargo(mes)}?`)) return;
  try {
    await apiFetch(`/api/rrhh/escalas-historicas/${encodeURIComponent(mes)}`, { method: 'DELETE' });
    showToast(`Escala de ${fmtMesLargo(mes)} eliminada`, 'success');
    loadHistorialEscalas();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

// --- EVENT LISTENERS ---
document.addEventListener('DOMContentLoaded', async () => {
  // Detect embedded mode inside DAO PLANTA shell
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get('embedded') === '1') {
    document.body.classList.add('embedded-mode');
  }

  // Listen for parent DAO PLANTA shell screen switch messages
  window.addEventListener('message', event => {
    if (event.origin !== window.location.origin) return;
    if (event.data && event.data.type === 'rrhh-switch-screen' && event.data.screen) {
      showScreen(event.data.screen);
    }
  });
  window.switchRrhhScreen = showScreen;

  attachMoneyInputFormatters();

  // Sidebar nav
  document.querySelectorAll('.nav-item').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      showScreen(a.dataset.screen);
    });
  });

  document.getElementById('sidebar-toggle').addEventListener('click', () => {
    const isCompactViewport = window.innerWidth <= 1024 || window.innerHeight <= 520;
    if (isCompactViewport) {
      document.getElementById('app-sidebar').classList.toggle('open');
      document.getElementById('sidebar-backdrop').classList.toggle('open');
    } else {
      document.body.classList.toggle('sidebar-collapsed');
    }
  });
  document.getElementById('sidebar-backdrop').addEventListener('click', closeMobileSidebar);
  window.addEventListener('resize', () => {
    if (window.innerWidth <= 1024 || window.innerHeight <= 520) {
      document.body.classList.remove('sidebar-collapsed');
    } else {
      closeMobileSidebar();
    }
  });

  // Resumen filters & bulk PDFs
  ['resumen-filter-mes', 'resumen-filter-emp', 'resumen-filter-reg'].forEach(id => {
    document.getElementById(id).addEventListener('change', loadResumen);
  });

  document.getElementById('btn-download-mes-pdf').addEventListener('click', () => {
    const mes = document.getElementById('resumen-filter-mes').value;
    const q = mes && mes !== '__ALL__' ? `?mes=${encodeURIComponent(mes)}` : '';
    window.location.href = `/api/rrhh/liquidaciones/pdf-mes${q}`;
  });
  document.getElementById('btn-download-mes-zip').addEventListener('click', () => {
    const mes = document.getElementById('resumen-filter-mes').value;
    const q = mes && mes !== '__ALL__' ? `?mes=${encodeURIComponent(mes)}` : '';
    window.location.href = `/api/rrhh/liquidaciones/pdf-zip${q}`;
  });

  // Liquidar selectors & live recalculation
  document.getElementById('liq-mes').addEventListener('change', loadLiquidacionEditor);
  document.getElementById('liq-empleado').addEventListener('change', loadLiquidacionEditor);

  document.getElementById('liq-sabados').addEventListener('input', () => {
    const sab = Number(document.getElementById('liq-sabados').value || 0);
    const pagInput = document.getElementById('liq-sabados-pagados');
    if (Number(pagInput.value || 0) === state.liq.lastSabadosVal) {
      pagInput.value = sab;
    }
    state.liq.lastSabadosVal = sab;
    updateLiveReceipt();
  });

  [
    'liq-sueldo-basico', 'liq-valor-sabado',
    'liq-dias-normales', 'liq-feriados', 'liq-sabados-pagados',
    'liq-horas-extras', 'liq-turnos-noche', 'liq-combustible',
    'liq-telefono', 'liq-transferencia', 'liq-aguinaldo-monto', 'liq-notas'
  ].forEach(id => {
    document.getElementById(id).addEventListener('input', updateLiveReceipt);
  });

  document.getElementById('btn-usar-escala-actual').addEventListener('click', () => {
    const { cat } = getSelectedEmployeeAndCategory();
    if (!cat) return;
    setMoneyInput('liq-sueldo-basico', cat.sueldo_basico);
    setMoneyInput('liq-valor-sabado', cat.valor_sabado || 0);
    if (state.liq.snapshot) {
      state.liq.snapshot.categoria_nombre = cat.nombre;
    }
    updateLiveReceipt();
    showToast(`Aplicados los valores actuales de categoría ${cat.nombre}`, 'info');
  });

  document.getElementById('btn-editar-escala-mes').addEventListener('click', () => {
    const mes = document.getElementById('hist-escala-mes').value;
    openHistEscalaEditor(mes);
  });
  document.getElementById('btn-save-hist-editor').addEventListener('click', saveHistEscalaEditor);

  ['liq-asistencia', 'liq-supervision'].forEach(id => {
    document.getElementById(id).addEventListener('change', updateLiveReceipt);
  });

  document.getElementById('liq-aguinaldo-check').addEventListener('change', e => {
    const montoInput = document.getElementById('liq-aguinaldo-monto');
    montoInput.disabled = !e.target.checked;
    if (!e.target.checked) montoInput.value = '';
    updateLiveReceipt();
  });

  document.getElementById('btn-guardar-liq').addEventListener('click', () => saveLiquidacion(false));
  document.getElementById('btn-guardar-y-pdf').addEventListener('click', () => saveLiquidacion(true));
  document.getElementById('btn-preview-pdf').addEventListener('click', () => {
    if (state.liq.id) window.location.href = `/api/rrhh/liquidaciones/${state.liq.id}/pdf`;
  });

  // Mouse-wheel zoom & click-and-drag pan on the Side-by-Side photo pane
  const comparePane = document.getElementById('compare-photo-pane');
  if (comparePane) {
    comparePane.addEventListener('wheel', e => {
      e.preventDefault();
      zoomComparePhoto(e.deltaY < 0 ? 0.15 : -0.15);
    }, { passive: false });

    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let origPanX = 0;
    let origPanY = 0;

    comparePane.addEventListener('mousedown', e => {
      isDragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      origPanX = state.liq.photoPanX || 0;
      origPanY = state.liq.photoPanY || 0;
      comparePane.classList.add('dragging');
    });
    window.addEventListener('mousemove', e => {
      if (!isDragging) return;
      state.liq.photoPanX = origPanX + (e.clientX - dragStartX);
      state.liq.photoPanY = origPanY + (e.clientY - dragStartY);
      applyPhotoRotation();
    });
    window.addEventListener('mouseup', () => {
      if (!isDragging) return;
      isDragging = false;
      comparePane.classList.remove('dragging');
    });
    comparePane.addEventListener('dblclick', () => {
      if ((state.liq.photoZoom || 1) > 1.05) resetComparePhotoView();
      else zoomComparePhoto(0.6);
    });
  }

  // Dropzone for planilla photo
  const dropzone = document.getElementById('planilla-dropzone');
  const fileInput = document.getElementById('planilla-file-input');
  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', e => {
    if (e.target.files[0]) handlePlanillaPhotoUpload(e.target.files[0]);
    fileInput.value = '';
  });
  dropzone.addEventListener('dragover', e => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', e => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) handlePlanillaPhotoUpload(e.dataTransfer.files[0]);
  });

  // Adelantos PDF/Image dropzone
  const adDropzone = document.getElementById('adelanto-dropzone');
  const adFileInput = document.getElementById('adelanto-file-input');
  adDropzone.addEventListener('click', () => adFileInput.click());
  adFileInput.addEventListener('change', e => {
    if (e.target.files[0]) handleAdelantoComprobanteUpload(e.target.files[0]);
    adFileInput.value = '';
  });
  adDropzone.addEventListener('dragover', e => { e.preventDefault(); adDropzone.classList.add('dragover'); });
  adDropzone.addEventListener('dragleave', () => adDropzone.classList.remove('dragover'));
  adDropzone.addEventListener('drop', e => {
    e.preventDefault();
    adDropzone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) handleAdelantoComprobanteUpload(e.dataTransfer.files[0]);
  });
  document.getElementById('btn-clear-comprobante').addEventListener('click', clearAdelantoComprobante);

  // Sync mes del sueldo automatically when user changes delivery date manually
  document.getElementById('ad-fecha').addEventListener('change', e => {
    if (e.target.value && e.target.value.length >= 7) {
      document.getElementById('ad-mes').value = e.target.value.slice(0, 7);
    }
  });

  // Adelantos form & filters
  document.getElementById('form-adelanto').addEventListener('submit', async e => {
    e.preventDefault();
    const montoVal = getMoneyInput('ad-monto');
    if (montoVal <= 0) {
      showToast('Ingresá un monto mayor a $0', 'error');
      return;
    }
    try {
      await apiFetch('/api/rrhh/adelantos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          empleado_id: Number(document.getElementById('ad-empleado').value),
          mes: document.getElementById('ad-mes').value,
          fecha: document.getElementById('ad-fecha').value,
          monto: montoVal,
          nota: document.getElementById('ad-nota').value.trim(),
          forma_pago: document.getElementById('ad-forma-pago').value,
          comprobante_url: document.getElementById('ad-comprobante-url').value,
        }),
      });
      document.getElementById('ad-monto').value = '';
      document.getElementById('ad-nota').value = '';
      document.getElementById('ad-forma-pago').value = 'efectivo';
      clearAdelantoComprobante();
      showToast('Adelanto registrado correctamente', 'success');
      loadAdelantos();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('ad-filter-mes').addEventListener('change', loadAdelantos);
  document.getElementById('ad-filter-emp').addEventListener('change', loadAdelantos);

  // Empleados form
  document.getElementById('form-empleado').addEventListener('submit', async e => {
    e.preventDefault();
    const id = document.getElementById('emp-id').value;
    const payload = {
      nombre: document.getElementById('emp-nombre').value.trim(),
      categoria_id: Number(document.getElementById('emp-categoria').value),
      registrado: document.getElementById('emp-registrado').checked,
      cobra_supervision: document.getElementById('emp-supervision').checked,
      activo: document.getElementById('emp-activo').checked,
    };
    try {
      if (id) {
        await apiFetch(`/api/rrhh/empleados/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        showToast('Empleado actualizado', 'success');
      } else {
        await apiFetch('/api/rrhh/empleados', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        showToast('Empleado creado', 'success');
      }
      resetEmpleadoForm();
      await refreshCoreData();
      renderEmpleadosTable();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('btn-emp-cancel').addEventListener('click', resetEmpleadoForm);

  // Categorias form
  document.getElementById('form-categoria').addEventListener('submit', async e => {
    e.preventDefault();
    const id = document.getElementById('cat-id').value;
    const payload = {
      nombre: document.getElementById('cat-nombre').value.trim(),
      tipo_calculo: document.getElementById('cat-tipo').value,
      sueldo_basico: getMoneyInput('cat-basico'),
      valor_sabado: getMoneyInput('cat-sabado'),
      horas_diarias: Number(document.getElementById('cat-horas').value || 9),
    };
    try {
      if (id) {
        await apiFetch(`/api/rrhh/categorias/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        showToast('Categoría actualizada', 'success');
      } else {
        await apiFetch('/api/rrhh/categorias', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        showToast('Categoría creada', 'success');
      }
      resetCategoriaForm();
      await refreshCoreData();
      renderCategoriasTable();
      loadHistorialEscalas();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  document.getElementById('btn-cat-cancel').addEventListener('click', resetCategoriaForm);

  // Aumento masivo
  document.getElementById('form-aumento-masivo').addEventListener('submit', async e => {
    e.preventDefault();
    const pct = Number(document.getElementById('aumento-pct').value || 0);
    if (!pct) return;
    if (!confirm(`¿Aplicar un aumento del ${pct}% a los sueldos básicos seleccionados?`)) return;
    try {
      const res = await apiFetch('/api/rrhh/categorias/aumento-masivo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          porcentaje: pct,
          incluir_sabado: document.getElementById('aumento-sabado').checked,
          solo_planta: document.getElementById('aumento-solo-planta').checked,
        }),
      });
      document.getElementById('aumento-pct').value = '';
      await refreshCoreData();
      renderCategoriasTable();
      loadHistorialEscalas();
      showToast(`Aumento aplicado a ${res.updated} categoría(s)`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Config forms
  document.getElementById('form-config-calc').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/rrhh/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          valor_turno_noche: getMoneyInput('cfg-turno-noche'),
          dias_normales_mes: Number(document.getElementById('cfg-dias-mes').value),
          horas_diarias_planta: Number(document.getElementById('cfg-horas-dia').value),
          multiplicador_hora_extra: Number(document.getElementById('cfg-mult-extra').value),
          porcentaje_asistencia_perfecta: Number(document.getElementById('cfg-pct-asis').value),
          porcentaje_supervision: Number(document.getElementById('cfg-pct-sup').value),
        }),
      });
      state.config = res.config;
      showToast('Parámetros de cálculo guardados', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('form-config-ai').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const res = await apiFetch('/api/rrhh/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gemini_api_key: document.getElementById('cfg-gemini-key').value.trim(),
          gemini_model: document.getElementById('cfg-gemini-model').value,
        }),
      });
      state.config = res.config;
      populateConfigForm();
      showToast('Configuración de Gemini IA guardada', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-toggle-key').addEventListener('click', () => {
    const inp = document.getElementById('cfg-gemini-key');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  // Export / Import RRHH JSON backup
  const btnExport = document.getElementById('btn-rrhh-export-json');
  if (btnExport) {
    btnExport.addEventListener('click', async () => {
      try {
        const data = await apiFetch('/api/rrhh/export-json');
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `DAO_RRHH_Backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('Respaldo RRHH descargado', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  const btnImport = document.getElementById('btn-rrhh-import-json');
  const inpImport = document.getElementById('rrhh-import-file');
  if (btnImport && inpImport) {
    btnImport.addEventListener('click', () => inpImport.click());
    inpImport.addEventListener('change', async e => {
      const file = e.target.files[0];
      inpImport.value = '';
      if (!file) return;
      if (!confirm('¿Importar este archivo JSON de RRHH? Se reemplazarán los datos actuales del módulo RRHH (no toca máquinas, calidad ni producción).')) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const res = await apiFetch('/api/rrhh/import-json', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed),
        });
        await refreshCoreData();
        populateConfigForm();
        showToast(`Importación exitosa: ${res.empleados} empleados, ${res.categorias} categorías, ${res.liquidaciones} liquidaciones.`, 'success');
      } catch (err) {
        showToast(`Error al importar: ${err.message}`, 'error');
      }
    });
  }

  // Boot
  try {
    await refreshCoreData();
    const initialScreen = urlParams.get('screen');
    if (initialScreen && document.getElementById(initialScreen)) {
      showScreen(initialScreen);
    } else {
      await loadResumen();
    }
  } catch (err) {
    showToast(`Error al iniciar: ${err.message}`, 'error');
  }
});
