import json
import re
import calendar
from datetime import date

MESES_CORTO = {
    1: "Ene", 2: "Feb", 3: "Mar", 4: "Abr", 5: "May", 6: "Jun",
    7: "Jul", 8: "Ago", 9: "Sep", 10: "Oct", 11: "Nov", 12: "Dic"
}

MESES_LARGO = {
    1: "Enero", 2: "Febrero", 3: "Marzo", 4: "Abril", 5: "Mayo", 6: "Junio",
    7: "Julio", 8: "Agosto", 9: "Septiembre", 10: "Octubre", 11: "Noviembre", 12: "Diciembre"
}


def format_mes_corto(mes_str):
    """'2026-11' -> 'Nov 2026'"""
    try:
        year, month = mes_str.split("-")
        return f"{MESES_CORTO[int(month)]} {int(year)}"
    except Exception:
        return str(mes_str or "")


def format_mes_largo(mes_str):
    """'2026-11' -> 'Noviembre 2026'"""
    try:
        year, month = mes_str.split("-")
        return f"{MESES_LARGO[int(month)]} {int(year)}"
    except Exception:
        return str(mes_str or "")


def format_ars(value, decimals=0, signed=False):
    """Formats number as Argentine currency: 1214024 -> '$ 1.214.024' or '$ 6.131,43'."""
    val = float(value or 0)
    is_neg = val < 0
    abs_val = abs(val)
    if decimals == 0:
        rounded = int(round(abs_val))
        formatted = f"{rounded:,}".replace(",", ".")
    else:
        formatted = f"{abs_val:,.{decimals}f}"
        # Swap , and . for Argentine notation
        formatted = formatted.replace(",", "_").replace(".", ",").replace("_", ".")
    if is_neg:
        return f"-$ {formatted}"
    if signed and val > 0:
        return f"+$ {formatted}"
    return f"$ {formatted}"


def format_num(value):
    """Formats numeric quantity cleanly: 38.0 -> '38', 38.5 -> '38,5'."""
    val = float(value or 0)
    if abs(val - round(val)) < 1e-6:
        return str(int(round(val)))
    return f"{val:.2f}".rstrip("0").rstrip(".").replace(".", ",")


def get_weekdays_in_month(mes_str):
    """Returns count of Monday-Friday days in YYYY-MM."""
    try:
        year, month = map(int, mes_str.split("-"))
        _, num_days = calendar.monthrange(year, month)
        return sum(1 for d in range(1, num_days + 1) if date(year, month, d).weekday() < 5)
    except Exception:
        return 22


def build_adelantos_label(adelantos_lista):
    """Builds 'Adelantos: $250.000 + $50.000' or 'Descuentos' when empty."""
    amounts = [float(a.get("monto", 0) if isinstance(a, dict) else a) for a in (adelantos_lista or [])]
    amounts = [a for a in amounts if a > 0]
    if not amounts:
        return "Adelantos: $0"
    parts = [format_ars(a, decimals=0).replace("$ ", "$") for a in amounts]
    return "Adelantos: " + " + ".join(parts)


def calculate_liquidacion(payload, categoria, empleado, config):
    """
    Calculates complete salary breakdown matching DAO's exact Excel logic.
    Snapshots rates from categoria/config unless explicitly overridden in payload.
    """
    tipo_calculo = (
        payload.get("tipo_calculo")
        or (empleado.get("tipo_calculo") if empleado else None)
        or (categoria.get("tipo_calculo") if categoria else None)
        or "planta"
    )

    sueldo_basico = float(
        payload["sueldo_basico"]
        if payload.get("sueldo_basico") is not None
        else (categoria.get("sueldo_basico", 0) if categoria else 0)
    )
    valor_sabado = float(
        payload["valor_sabado"]
        if payload.get("valor_sabado") is not None
        else (categoria.get("valor_sabado", 0) if categoria else 0)
    )
    valor_adicional_feriado = float(
        payload["valor_adicional_feriado"]
        if payload.get("valor_adicional_feriado") is not None
        else valor_sabado
    )
    dias_normales_base = int(
        payload.get("dias_normales_base")
        or config.get("dias_normales_mes", 22)
    )
    horas_diarias = float(
        payload.get("horas_diarias")
        or (categoria.get("horas_diarias") if categoria else None)
        or config.get("horas_diarias_planta", 9)
    )
    valor_turno_noche = float(
        payload["valor_turno_noche"]
        if payload.get("valor_turno_noche") is not None
        else config.get("valor_turno_noche", 15000)
    )
    pct_asistencia = float(
        payload["porcentaje_asistencia"]
        if payload.get("porcentaje_asistencia") is not None
        else config.get("porcentaje_asistencia_perfecta", 10)
    )
    pct_supervision = float(
        payload["porcentaje_supervision"]
        if payload.get("porcentaje_supervision") is not None
        else config.get("porcentaje_supervision", 15)
    )
    mult_hora_extra = float(
        payload["multiplicador_hora_extra"]
        if payload.get("multiplicador_hora_extra") is not None
        else config.get("multiplicador_hora_extra", 2)
    )

    # Derived unit rates (keep full float precision like Excel)
    valor_dia_exact = sueldo_basico / dias_normales_base if dias_normales_base > 0 else 0.0
    valor_hora_normal_exact = valor_dia_exact / horas_diarias if horas_diarias > 0 else 0.0
    valor_hora_extra_exact = valor_hora_normal_exact * mult_hora_extra

    # Registration & transfer
    registrado = bool(
        payload["registrado"]
        if "registrado" in payload and payload["registrado"] is not None
        else (empleado.get("registrado", False) if empleado else False)
    )
    transferencia = float(payload.get("transferencia") or 0) if registrado else 0.0

    # Aguinaldo
    incluir_aguinaldo = bool(payload.get("incluir_aguinaldo", False))
    if incluir_aguinaldo:
        if payload.get("aguinaldo_monto") is not None and str(payload.get("aguinaldo_monto")).strip() != "":
            importe_aguinaldo = round(float(payload["aguinaldo_monto"]))
        else:
            importe_aguinaldo = round(sueldo_basico / 2.0)
    else:
        importe_aguinaldo = 0

    # Advances
    adelantos_lista = payload.get("adelantos_lista") or []
    total_adelantos = round(
        sum(float(a.get("monto", 0) if isinstance(a, dict) else a) for a in adelantos_lista)
    )
    adelantos_label = build_adelantos_label(adelantos_lista)

    # Saturday / Holiday worked
    sabados_feriados_trabajados = int(payload.get("sabados_feriados_trabajados") or 0)
    if payload.get("sabados_feriados_pagados_efectivo") is not None:
        sabados_feriados_pagados_efectivo = int(payload.get("sabados_feriados_pagados_efectivo") or 0)
    else:
        sabados_feriados_pagados_efectivo = sabados_feriados_trabajados
    importe_sabados_feriados = round(sabados_feriados_trabajados * valor_sabado)
    importe_sabados_ya_pagados = round(sabados_feriados_pagados_efectivo * valor_sabado)

    # Mode-specific calculations
    if tipo_calculo == "planta":
        dias_normales_trabajados = int(payload.get("dias_normales_trabajados") or 0)
        feriados = int(payload.get("feriados") or 0)
        horas_extras = float(payload.get("horas_extras") or 0)
        turnos_noche = int(payload.get("turnos_noche") or 0)
        asistencia_perfecta = bool(payload.get("asistencia_perfecta", False))
        supervision = bool(
            payload["supervision"]
            if "supervision" in payload and payload["supervision"] is not None
            else (empleado.get("cobra_supervision", False) if empleado else False)
        )

        importe_dias_normales = round(dias_normales_trabajados * valor_dia_exact)
        importe_feriados = round(feriados * valor_dia_exact)
        importe_horas_extras = round(horas_extras * valor_hora_extra_exact)
        importe_turnos_noche = round(turnos_noche * valor_turno_noche)
        importe_asistencia = round(sueldo_basico * pct_asistencia / 100.0) if asistencia_perfecta else 0
        importe_supervision = round(sueldo_basico * pct_supervision / 100.0) if supervision else 0
        combustible = 0
        telefono = 0

        subtotal = (
            importe_dias_normales
            + importe_sabados_feriados
            + importe_feriados
            + importe_aguinaldo
            + importe_horas_extras
            + importe_turnos_noche
            + importe_asistencia
            + importe_supervision
        )
    elif tipo_calculo == "encargado":
        dias_normales_trabajados = 0
        feriados = 0
        horas_extras = 0.0
        turnos_noche = 0
        asistencia_perfecta = False
        supervision = False

        importe_dias_normales = round(sueldo_basico)
        importe_feriados = 0
        importe_horas_extras = 0
        importe_turnos_noche = 0
        importe_asistencia = 0
        importe_supervision = 0
        combustible = round(float(payload.get("combustible") or 0))
        telefono = round(float(payload.get("telefono") or 0))

        subtotal = (
            importe_dias_normales
            + combustible
            + telefono
            + importe_sabados_feriados
            + importe_aguinaldo
        )
    else:
        # "fijo" (Chofer, Admin 4 Hs, DAO, etc.)
        dias_normales_trabajados = 0
        feriados = 0
        horas_extras = 0.0
        turnos_noche = 0
        asistencia_perfecta = False
        supervision = False

        importe_dias_normales = round(sueldo_basico)
        importe_feriados = 0
        importe_horas_extras = 0
        importe_turnos_noche = 0
        importe_asistencia = 0
        importe_supervision = 0
        combustible = 0
        telefono = 0

        subtotal = (
            importe_dias_normales
            + importe_sabados_feriados
            + importe_aguinaldo
        )

    transferencia_rounded = round(transferencia)
    total_descuentos = transferencia_rounded + total_adelantos + importe_sabados_ya_pagados
    total_a_pagar = subtotal - total_descuentos

    # En blanco vs En negro summary for Dashboard
    monto_blanco = transferencia_rounded
    monto_negro = max(0, subtotal - transferencia_rounded)

    return {
        "tipo_calculo": tipo_calculo,
        "empleado_nombre": empleado.get("nombre", "") if empleado else payload.get("empleado_nombre", ""),
        "categoria_nombre": (
            payload.get("categoria_nombre")
            or (categoria.get("nombre", "") if categoria else "")
        ),
        "registrado": registrado,
        # Snapshot rates
        "sueldo_basico": round(sueldo_basico),
        "dias_normales_base": dias_normales_base,
        "horas_diarias": horas_diarias,
        "valor_dia": round(valor_dia_exact),
        "valor_dia_exact": valor_dia_exact,
        "valor_sabado": round(valor_sabado),
        "valor_adicional_feriado": round(valor_adicional_feriado),
        "valor_hora_normal": round(valor_hora_normal_exact, 2),
        "valor_hora_extra": round(valor_hora_extra_exact, 2),
        "valor_turno_noche": round(valor_turno_noche),
        "porcentaje_asistencia": pct_asistencia,
        "porcentaje_supervision": pct_supervision,
        "multiplicador_hora_extra": mult_hora_extra,
        # Quantities
        "dias_normales_trabajados": dias_normales_trabajados,
        "sabados_feriados_trabajados": sabados_feriados_trabajados,
        "sabados_feriados_pagados_efectivo": sabados_feriados_pagados_efectivo,
        "feriados": feriados,
        "horas_extras": horas_extras,
        "turnos_noche": turnos_noche,
        "asistencia_perfecta": asistencia_perfecta,
        "supervision": supervision,
        "incluir_aguinaldo": incluir_aguinaldo,
        "combustible": combustible,
        "telefono": telefono,
        # Amounts
        "importe_dias_normales": importe_dias_normales,
        "importe_sabados_feriados": importe_sabados_feriados,
        "importe_sabados_ya_pagados": importe_sabados_ya_pagados,
        "importe_feriados": importe_feriados,
        "transferencia": transferencia_rounded,
        "importe_aguinaldo": importe_aguinaldo,
        "importe_horas_extras": importe_horas_extras,
        "importe_turnos_noche": importe_turnos_noche,
        "importe_asistencia": importe_asistencia,
        "importe_supervision": importe_supervision,
        "subtotal": subtotal,
        "adelantos_lista": adelantos_lista,
        "adelantos_label": adelantos_label,
        "total_adelantos": total_adelantos,
        "total_descuentos": total_descuentos,
        "total_a_pagar": total_a_pagar,
        "monto_blanco": monto_blanco,
        "monto_negro": monto_negro,
    }


def summarize_planilla_dias(dias):
    """
    Deterministically computes monthly totals from the day-by-day attendance list.
    """
    dias_normales_trabajados = 0
    feriados = 0
    sabados_feriados_trabajados = 0
    sabados_feriados_pagados_efectivo = 0
    horas_extras = 0.0
    turnos_noche = 0
    ausencias = 0

    for d in (dias or []):
        estado = (d.get("estado") or "").strip().lower()
        hs = float(d.get("horas_extras") or 0)
        noche = bool(d.get("turno_noche", False))
        pagado = bool(d.get("pagado_efectivo", False))

        if estado == "trabajado":
            dias_normales_trabajados += 1
        elif estado == "ausente":
            ausencias += 1
        elif estado == "feriado":
            feriados += 1
        elif estado == "feriado_trabajado":
            feriados += 1
            sabados_feriados_trabajados += 1
            if pagado:
                sabados_feriados_pagados_efectivo += 1
        elif estado == "sabado_trabajado":
            sabados_feriados_trabajados += 1
            if pagado:
                sabados_feriados_pagados_efectivo += 1

        if hs > 0:
            horas_extras += hs
        if noche:
            turnos_noche += 1

    # Round extra hours to 2 decimals to avoid float artifacts (e.g., 38.5)
    horas_extras = round(horas_extras, 2)

    return {
        "dias_normales_trabajados": dias_normales_trabajados,
        "feriados": feriados,
        "sabados_feriados_trabajados": sabados_feriados_trabajados,
        "sabados_feriados_pagados_efectivo": sabados_feriados_pagados_efectivo,
        "horas_extras": horas_extras,
        "turnos_noche": turnos_noche,
        "ausencias": ausencias,
        "asistencia_perfecta": ausencias == 0,
    }


DEFAULT_GEMINI_MODELS = [
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-3.5-flash",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3.1-flash-lite",
    "gemini-flash-latest",
]

FAST_ORIENTATION_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite",
]


def _generate_with_gemini_fallback(genai, contents, preferred_model="auto", candidates_override=None, timeout=45):
    """
    Calls Gemini trying preferred_model first and automatically falling back to
    other available Flash/Lite models on 404 (unsupported), 429 (quota), or 503/504 (busy/timeout).
    Uses temperature=0.0 for deterministic OCR accuracy.
    """
    base_list = list(candidates_override) if candidates_override else list(DEFAULT_GEMINI_MODELS)
    if preferred_model and preferred_model != "auto" and not candidates_override:
        candidates = [preferred_model] + base_list
    else:
        candidates = base_list

    seen = set()
    ordered_models = []
    for m in candidates:
        if m and m not in seen:
            seen.add(m)
            ordered_models.append(m)

    last_error = None
    quota_errors = 0

    for model_name in ordered_models:
        try:
            model = genai.GenerativeModel(
                model_name,
                generation_config={"temperature": 0.0},
            )
            response = model.generate_content(
                contents,
                request_options={"timeout": timeout, "retry": None},
            )
            resp_text = (response.text or "").strip()
            if resp_text:
                return resp_text, model_name
        except Exception as exc:
            err_msg = str(exc)
            last_error = exc
            low = err_msg.lower()
            if any(tok in low for tok in ["account_state_invalid", "service account is deleted", "api_key_invalid", "api key not valid", "401"]):
                raise RuntimeError(
                    "Tu API Key de Gemini está vencida, deshabilitada o es inválida. "
                    "Creá una clave nueva gratis en https://aistudio.google.com/app/apikey y pegala en Configuración RRHH."
                ) from exc
            if any(tok in low for tok in ["429", "quota", "resourceexhausted", "rate limit", "too many requests"]):
                quota_errors += 1
                continue
            if any(tok in low for tok in ["503", "504", "unavailable", "high demand", "overloaded", "deadline", "timeout", "internal"]):
                continue
            if any(tok in low for tok in ["not found", "404", "not supported", "invalid model", "does not exist"]):
                continue
            raise

    if quota_errors > 0:
        raise RuntimeError(
            "Se alcanzó el límite gratuito diario en todos los modelos de Gemini de esta API Key. "
            "Podés intentar más tarde, usar otra API Key gratuita de otro proyecto en Google AI Studio, o cargar los datos a mano."
        )
    raise RuntimeError(f"No se pudo conectar con ningún modelo de Gemini: {last_error}")


def _smart_crop_planilla_image(img):
    """
    Fast pure-Pillow auto-crop that removes the desk/table background around
    the white attendance sheet without ever clipping the table borders or name.
    """
    from PIL import Image

    w, h = img.size
    if w < 200 or h < 200:
        return img

    scale = min(1.0, 500.0 / max(w, h))
    sw, sh = max(1, int(w * scale)), max(1, int(h * scale))
    gray = img.convert("L").resize((sw, sh), Image.Resampling.BILINEAR)
    px = gray.load()

    hist = gray.histogram()
    total = sw * sh
    acc, p72 = 0, 180
    for val in range(256):
        acc += hist[val]
        if acc >= total * 0.72:
            p72 = val
            break
    paper_thr = max(95, int(p72 * 0.74))

    # Locate the white paper sheet
    row_paper = [sum(1 for x in range(sw) if px[x, y] >= paper_thr) / sw for y in range(sh)]
    col_paper = [sum(1 for y in range(sh) if px[x, y] >= paper_thr) / sh for x in range(sw)]
    ys = [y for y, v in enumerate(row_paper) if v > 0.42]
    xs = [x for x, v in enumerate(col_paper) if v > 0.42]
    if not ys or not xs:
        return img
    py0, py1 = ys[0], ys[-1]
    px0, px1 = xs[0], xs[-1]

    # Slightly trim pure-white blank margins outside the printed black border (safe: stops at first dark ink)
    pw, ph = max(1, px1 - px0), max(1, py1 - py0)
    ink_thr = max(55, int(p72 * 0.65))
    inner_y0, inner_y1 = py0 + int(ph * 0.06), py1 - int(ph * 0.06)
    inner_x0, inner_x1 = px0 + int(pw * 0.06), px1 - int(pw * 0.06)

    gx0, gx1 = px0, px1
    # Scan from left edge inward up to 16% of paper width until hitting dark table ink
    max_trim_x = int(pw * 0.16)
    for x in range(px0 + 2, min(px1, px0 + max_trim_x)):
        dark_on_paper = sum(
            1 for y in range(inner_y0, inner_y1)
            if px[x, y] < ink_thr and (x + 4 <= px1 and px[x + 4, y] >= paper_thr)
        )
        if dark_on_paper / max(1, inner_y1 - inner_y0) > 0.08:
            gx0 = max(px0, x - 6)
            break

    for x in range(px1 - 2, max(px0, px1 - max_trim_x), -1):
        dark_on_paper = sum(
            1 for y in range(inner_y0, inner_y1)
            if px[x, y] < ink_thr and (x - 4 >= px0 and px[x - 4, y] >= paper_thr)
        )
        if dark_on_paper / max(1, inner_y1 - inner_y0) > 0.08:
            gx1 = min(px1, x + 6)
            break

    gy0, gy1 = py0, py1
    max_trim_y = int(ph * 0.12)
    for y in range(py0 + 2, min(py1, py0 + max_trim_y)):
        dark_on_paper = sum(
            1 for x in range(inner_x0, inner_x1)
            if px[x, y] < ink_thr and (y + 4 <= py1 and px[x, y + 4] >= paper_thr)
        )
        if dark_on_paper / max(1, inner_x1 - inner_x0) > 0.08:
            gy0 = max(py0, y - 5)
            break

    for y in range(py1 - 2, max(py0, py1 - max_trim_y), -1):
        dark_on_paper = sum(
            1 for x in range(inner_x0, inner_x1)
            if px[x, y] < ink_thr and (y - 4 >= py0 and px[x, y - 4] >= paper_thr)
        )
        if dark_on_paper / max(1, inner_x1 - inner_x0) > 0.08:
            gy1 = min(py1, y + 5)
            break

    cx0 = max(0, int(gx0 / scale))
    cy0 = max(0, int(gy0 / scale))
    cx1 = min(w, int(gx1 / scale))
    cy1 = min(h, int(gy1 / scale))

    # Sanity check: keep crop only if it retains >= 40% of image dimensions
    if (cx1 - cx0) >= w * 0.40 and (cy1 - cy0) >= h * 0.40:
        return img.crop((cx0, cy0, cx1, cy1))
    return img


def _auto_orient_planilla_image(genai, img, image_path):
    """
    Detects if the photographed attendance sheet is sideways/upside-down, physically
    rotates it upright, crops away the desk background to zoom in on the sheet,
    and saves the clean cropped upright image back for crisp UI & Gemini reading.
    """
    from PIL import Image

    thumb = img.copy()
    thumb.thumbnail((768, 768), Image.Resampling.LANCZOS)

    orient_prompt = """
Mira esta foto de una planilla de asistencia (tiene el nombre del MES en una franja gris de un extremo y el NOMBRE DEL EMPLEADO en el extremo opuesto).
¿Dónde está ubicado actualmente el título del MES en la imagen?
Responde ÚNICAMENTE con una de estas palabras exactas:
- ARRIBA (si el título del mes ya está arriba y el texto se lee derecho de izquierda a derecha)
- DERECHA (si la hoja está acostada con el título del mes en el borde derecho)
- ABAJO (si la hoja está cabeza abajo con el título del mes en el borde inferior)
- IZQUIERDA (si la hoja está acostada con el título del mes en el borde izquierdo)
"""
    result_img = img
    try:
        ans, _ = _generate_with_gemini_fallback(
            genai,
            [thumb, orient_prompt],
            candidates_override=FAST_ORIENTATION_MODELS,
            timeout=15,
        )
        ans_up = ans.upper()
        ccw_deg = 0
        if "DERECHA" in ans_up:
            ccw_deg = 90
        elif "ABAJO" in ans_up:
            ccw_deg = 180
        elif "IZQUIERDA" in ans_up:
            ccw_deg = 270

        if ccw_deg != 0:
            result_img = img.rotate(ccw_deg, expand=True)
    except Exception:
        pass

    try:
        result_img = _smart_crop_planilla_image(result_img)
    except Exception:
        pass

    try:
        save_img = result_img.convert("RGB") if image_path.lower().endswith((".jpg", ".jpeg")) else result_img
        save_img.save(image_path, quality=92)
    except Exception:
        pass
    return result_img


def scan_planilla_with_gemini(image_path, api_key, mes_esperado="", preferred_model="auto"):
    """
    Reads a handwritten DAO monthly attendance sheet image using Gemini Vision.
    Step 1: Physically straightens rotated phone photos upright.
    Step 2: Performs deterministic (temperature=0) cell-by-cell literal transcription
            with anti-hallucination validation.
    """
    import google.generativeai as genai
    from PIL import Image, ImageOps

    genai.configure(api_key=api_key)
    img = ImageOps.exif_transpose(Image.open(image_path))
    img = _auto_orient_planilla_image(genai, img, image_path)

    # Downscale the copy sent to Gemini to max 1600px (keeps handwriting sharp, cuts upload/inference time 3x)
    ai_img = img.copy()
    ai_img.thumbnail((1600, 1600), Image.Resampling.LANCZOS)

    mes_hint = f"El mes esperado que seleccionó el usuario es: {mes_esperado}." if mes_esperado else ""

    prompt = f"""
Eres un auditor experto y extremadamente riguroso en lectura de planillas manuscritas de asistencia laboral (DAO SRL, Argentina).
Tu prioridad absoluta es NO INVENTAR NI REPETIR DATOS entre casillas.
{mes_hint}

Estructura fija de la planilla (ya orientada derecha):
- Encabezado superior: nombre del MES (ej: SEPTIEMBRE, OCTUBRE, NOVIEMBRE).
- Pie inferior: NOMBRE Y APELLIDO DEL EMPLEADO en letras grandes.
- Grilla de 6 columnas: LUNES | MARTES | MIERCOLES | JUEVES | VIERNES | SABADO (NO existe columna Domingo).
- Las casillas tachadas con líneas diagonales negras impresas NO pertenecen al mes y deben omitirse.
- Cada casilla válida tiene impreso: "FECHA: <número>", "FIRMA:" y "OBS:".

INSTRUCCIONES CRÍTICAS PARA EVITAR ERRORES:
1. Lee estrictamente FILA POR FILA (Semana 1 a Semana 6) y de IZQUIERDA A DERECHA (Lunes a Sábado).
2. En CADA casilla, primero mira el número impreso junto a "FECHA:" y luego transcribe en "texto_literal" EXACTAMENTE la tinta manuscrita que ves DENTRO de los bordes de esa casilla y NADA MÁS.
3. PROHIBIDO arrastrar, copiar o suponer horas extras de casillas vecinas o de semanas anteriores.
   - Si una casilla SOLO tiene un tilde (✓) y el resto del recuadro está en blanco -> texto_literal: "✓", horas_extras: 0.
   - Si una casilla tiene un tilde (✓) y un tachón/borrón/garabato de birome encima de algo borrado -> texto_literal: "✓ [tachado]", horas_extras: 0, dudoso: true.
   - SOLO asigna horas_extras > 0 cuando en ESA MISMA casilla se lee claramente un número manuscrito de horas (ej: "4 HS", "2 HS", "1 HS", "6 HS", "1/2 HS", "1 1/2").
   - Nunca confundas un tilde (✓) con un número "1" ni con "4".
4. Reglas de estado:
   - Lunes a Viernes con tilde (✓), firma o horas -> estado: "trabajado".
   - Lunes a Viernes con "AUSENTE", "FALTA", "A", "X" grande o totalmente vacío sin ser feriado -> estado: "ausente".
   - Día con "FERIADO" (impreso o manuscrito) SIN "Si", "P", tilde ni horas -> estado: "feriado".
   - Día con "FERIADO" Y ADEMÁS "Si", "Si P", "P", tilde (✓) o horas -> estado: "feriado_trabajado". Si tiene "P", pagado_efectivo: true.
   - Columna SABADO con "X", raya o totalmente vacío -> estado: "sabado_no_trabajado".
   - Columna SABADO con "Si", "Si P", la letra "P" o "p" manuscrita sola, firma o tilde (cualquier marca de asistencia distinta de "X") -> estado: "sabado_trabajado". Si aparece la letra "P" o "p" (sola o junto a "Si"), pon pagado_efectivo: true; si dice solo "Si" sin "P", pagado_efectivo: false. Si el símbolo en Sábado no es claramente una "X", márcalo además dudoso: true para revisión.
5. Turno Noche: SOLO pon turno_noche: true si en esa casilla específica está escrita la palabra "NOCHE".
6. Marca dudoso: true si alguna casilla tiene un tachón/borrón o letra ambigua.

Responde ÚNICAMENTE con un objeto JSON válido (sin texto adicional ni bloques ```json):
{{
  "mes_detectado": "SEPTIEMBRE",
  "empleado_detectado": "TIAGO DAGOSTINO",
  "observaciones_generales": "breve comentario si hubo tachones o algo dudoso, o vacío",
  "dias": [
    {{
      "dia": 1,
      "dia_semana": "Martes",
      "texto_literal": "✓ 4 HS",
      "estado": "trabajado",
      "horas_extras": 4,
      "turno_noche": false,
      "pagado_efectivo": false,
      "dudoso": false,
      "observacion": "✓ 4 HS"
    }},
    {{
      "dia": 4,
      "dia_semana": "Viernes",
      "texto_literal": "✓",
      "estado": "trabajado",
      "horas_extras": 0,
      "turno_noche": false,
      "pagado_efectivo": false,
      "dudoso": false,
      "observacion": "✓"
    }}
  ]
}}
"""

    resp_text, used_model = _generate_with_gemini_fallback(
        genai, [ai_img, prompt], preferred_model=preferred_model, timeout=30
    )

    resp_text = re.sub(r"^```json\s*", "", resp_text, flags=re.IGNORECASE)
    resp_text = re.sub(r"\s*```$", "", resp_text).strip()

    parsed = json.loads(resp_text)
    dias = parsed.get("dias") or []
    # Normalize each day entry + deterministic anti-hallucination cross-check
    clean_dias = []
    for d in dias:
        estado = str(d.get("estado") or "trabajado").strip().lower()
        if estado not in ("trabajado", "ausente", "feriado", "feriado_trabajado", "sabado_trabajado", "sabado_no_trabajado"):
            estado = "trabajado"
        texto_lit = str(d.get("texto_literal") or d.get("observacion") or "").strip()
        obs = str(d.get("observacion") or texto_lit).strip()
        hs = float(d.get("horas_extras") or 0)
        dudoso = bool(d.get("dudoso", False))

        # Safety check: if literal transcription has NO digit at all (e.g. just "✓"), hours MUST be 0
        if hs > 0 and texto_lit and not re.search(r"\d", texto_lit):
            hs = 0.0
        # Safety check: if marked as tachado/borrado without clear remaining hours, flag dudoso
        if "tachad" in texto_lit.lower() or "borr" in texto_lit.lower():
            dudoso = True

        clean_dias.append({
            "dia": int(d.get("dia") or 0),
            "dia_semana": str(d.get("dia_semana") or ""),
            "estado": estado,
            "horas_extras": hs,
            "turno_noche": bool(d.get("turno_noche", False)),
            "pagado_efectivo": bool(d.get("pagado_efectivo", False)),
            "dudoso": dudoso,
            "observacion": obs,
        })
    clean_dias.sort(key=lambda x: x["dia"])

    resumen = summarize_planilla_dias(clean_dias)
    return {
        "mes_detectado": parsed.get("mes_detectado", ""),
        "empleado_detectado": parsed.get("empleado_detectado", ""),
        "observaciones_generales": parsed.get("observaciones_generales", ""),
        "modelo_usado": used_model,
        "dias": clean_dias,
        "resumen": resumen,
    }


def scan_comprobante_adelanto_with_gemini(file_path, mime_type, api_key, empleados_lista, preferred_model="auto"):
    """
    Reads a PDF or image transfer receipt (comprobante bancario / billetera virtual)
    using Gemini to auto-fill an employee advance (adelanto).
    """
    import google.generativeai as genai

    genai.configure(api_key=api_key)

    with open(file_path, "rb") as f:
        raw_bytes = f.read()

    media_part = {"mime_type": mime_type, "data": raw_bytes}

    emp_lines = "\n".join(
        f"- ID {e['id']}: {e['nombre']}" for e in (empleados_lista or [])
    )

    prompt = f"""
Eres un asistente administrativo de RRHH en Argentina (DAO SRL).
Analiza el comprobante de transferencia bancaria, billetera virtual (Mercado Pago, etc.) o recibo de adelanto adjunto (PDF o imagen).

Lista de empleados registrados en el sistema:
{emp_lines or "(sin empleados cargados)"}

Extrae con precisión:
1. "destinatario_detectado": nombre completo de la persona que RECIBE el dinero (destinatario / titular destino / beneficiario). NO pongas al remitente (quien envía).
2. "empleado_id_sugerido": el ID numérico del empleado de la lista superior que corresponde al destinatario (ten en cuenta que los bancos suelen escribir "APELLIDO NOMBRE" o incluir segundo nombre). Si no coincide con ninguno, devuelve null.
3. "monto": monto numérico total transferido (solo número, sin signo $ ni separadores de miles; ej: 250000 o 50000.50).
4. "fecha": fecha de la operación en formato ISO "YYYY-MM-DD" (ej: "2026-11-10"). Si no figura el año, usa el año actual o devuelve "".
5. "nota_sugerida": breve descripción útil para el registro (ej: "Transferencia Banco Galicia", "Transferencia Mercado Pago", o referencia corta).
6. "observacion": si algún dato fue dudoso o no se pudo leer bien, indícalo brevemente; si todo está claro, cadena vacía.

Responde ÚNICAMENTE con un objeto JSON válido (sin texto adicional ni bloques ```json):
{{
  "destinatario_detectado": "CHAMORRO ANDRES",
  "empleado_id_sugerido": 1,
  "monto": 250000,
  "fecha": "2026-11-10",
  "nota_sugerida": "Transferencia bancaria",
  "observacion": ""
}}
"""

    resp_text, used_model = _generate_with_gemini_fallback(
        genai, [media_part, prompt], preferred_model=preferred_model
    )

    resp_text = re.sub(r"^```json\s*", "", resp_text, flags=re.IGNORECASE)
    resp_text = re.sub(r"\s*```$", "", resp_text).strip()
    parsed = json.loads(resp_text)

    fecha = str(parsed.get("fecha") or "").strip()
    mes = fecha[:7] if re.match(r"^\d{4}-\d{2}-\d{2}$", fecha) else ""

    raw_emp_id = parsed.get("empleado_id_sugerido")
    emp_id = None
    if raw_emp_id is not None and str(raw_emp_id).strip() != "":
        try:
            emp_id = int(raw_emp_id)
        except Exception:
            emp_id = None

    # Fallback fuzzy name match if Gemini didn't map the ID
    dest_name = str(parsed.get("destinatario_detectado") or "").strip()
    if emp_id is None and dest_name and empleados_lista:
        dest_tokens = set(re.findall(r"[a-zA-ZáéíóúñÁÉÍÓÚÑ]+", dest_name.lower()))
        best_score = 0
        for e in empleados_lista:
            e_tokens = set(re.findall(r"[a-zA-ZáéíóúñÁÉÍÓÚÑ]+", e["nombre"].lower()))
            overlap = len(dest_tokens & e_tokens)
            if overlap > best_score and overlap >= 1:
                best_score = overlap
                emp_id = e["id"]

    monto_raw = parsed.get("monto") or 0
    try:
        monto_val = round(float(monto_raw))
    except Exception:
        monto_val = 0

    return {
        "destinatario_detectado": dest_name,
        "empleado_id_sugerido": emp_id,
        "monto": monto_val,
        "fecha": fecha,
        "mes": mes,
        "nota_sugerida": str(parsed.get("nota_sugerida") or "Transferencia").strip(),
        "observacion": str(parsed.get("observacion") or "").strip(),
        "modelo_usado": used_model,
    }
