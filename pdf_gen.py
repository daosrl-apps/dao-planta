import io
import re
import zipfile
from fpdf import FPDF
from rrhh_calc import format_ars, format_mes_corto, format_num


def _safe_filename(text):
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", (text or "Empleado").strip())
    return cleaned.strip("_") or "Empleado"


def _latin1(text):
    """Ensure strings render cleanly with standard Helvetica font in fpdf2."""
    return str(text or "").encode("latin-1", "replace").decode("latin-1")


def _draw_receipt_on_pdf(pdf, liq):
    """
    Renders a single employee salary summary receipt onto the current page,
    faithfully reproducing DAO's exact Excel receipt format.
    """
    pdf.add_page()
    pdf.set_auto_page_break(auto=True, margin=14)

    # Centered receipt table width (165mm inside A4 210mm -> 22.5mm margins)
    margin_x = 22.5
    total_w = 165.0
    col1_w = 95.0
    col2_w = 32.0
    col3_w = 38.0
    row_h = 8.2

    # Small subtle header brand line
    pdf.set_xy(margin_x, 14)
    pdf.set_font("Helvetica", "B", 10)
    pdf.set_text_color(100, 116, 139)
    pdf.cell(total_w, 6, _latin1("DAO SRL  -  RESUMEN DE SUELDO"), border=0, align="R", new_x="LMARGIN", new_y="NEXT")
    pdf.ln(3)

    tipo = liq.get("tipo_calculo", "planta")
    emp_nombre = _latin1(liq.get("empleado_nombre", ""))
    cat_nombre = _latin1(liq.get("categoria_nombre", ""))
    mes_corto = _latin1(format_mes_corto(liq.get("mes", "")))

    # --- SECTION 1: TOP REFERENCE TABLE (Employee, Category & Base Rates) ---
    pdf.set_draw_color(148, 163, 184)
    pdf.set_line_width(0.25)

    # Header row: Employee Name | Category
    pdf.set_x(margin_x)
    pdf.set_fill_color(30, 41, 59)  # Dark slate header
    pdf.set_text_color(248, 250, 252)
    pdf.set_font("Helvetica", "B", 11)
    pdf.cell(col1_w + col2_w, 9.5, f"  {emp_nombre}", border=1, align="L", fill=True)
    pdf.set_fill_color(241, 193, 3)  # DAO Gold accent
    pdf.set_text_color(15, 23, 42)
    pdf.cell(col3_w, 9.5, cat_nombre, border=1, align="C", fill=True, new_x="LMARGIN", new_y="NEXT")

    pdf.set_text_color(15, 23, 42)

    if tipo == "planta":
        top_rows = [
            ("Sueldo Basico", format_ars(liq.get("sueldo_basico", 0))),
            ("Dias Normales", str(liq.get("dias_normales_base", 22))),
            ("Horas Diarias", format_num(liq.get("horas_diarias", 9))),
            ("Valor Dia", format_ars(liq.get("valor_dia", 0))),
            ("Valor Dia Sabado", format_ars(liq.get("valor_sabado", 0))),
            ("Valor Adicional Feriado Trabajado", format_ars(liq.get("valor_adicional_feriado", liq.get("valor_sabado", 0)))),
            ("Valor Horas Normales", format_ars(liq.get("valor_hora_normal", 0), decimals=2)),
            ("Valor Horas Extras (100%)", format_ars(liq.get("valor_hora_extra", 0), decimals=2)),
        ]
    else:
        top_rows = [
            ("Sueldo Basico", format_ars(liq.get("sueldo_basico", 0))),
        ]
        if liq.get("valor_sabado", 0) > 0 and liq.get("sabados_feriados_trabajados", 0) > 0:
            top_rows.append(("Valor Dia Sabado", format_ars(liq.get("valor_sabado", 0))))

    for idx, (label, val) in enumerate(top_rows):
        pdf.set_x(margin_x)
        fill = idx % 2 == 1
        pdf.set_fill_color(248, 250, 252) if fill else pdf.set_fill_color(255, 255, 255)
        pdf.set_font("Helvetica", "", 10)
        pdf.cell(col1_w + col2_w, row_h, f"  {_latin1(label)}", border=1, align="L", fill=fill)
        pdf.set_font("Helvetica", "B" if idx == 0 else "", 10)
        pdf.cell(col3_w, row_h, f"{_latin1(val)}  ", border=1, align="R", fill=fill, new_x="LMARGIN", new_y="NEXT")

    pdf.ln(7)

    # --- SECTION 2: MONTHLY PAYROLL LIQUIDATION TABLE ---
    pdf.set_x(margin_x)
    pdf.set_fill_color(226, 232, 240)
    pdf.set_text_color(15, 23, 42)
    pdf.set_font("Helvetica", "B", 10.5)
    pdf.cell(col1_w, 9.0, f"  Total Sueldos {mes_corto}", border=1, align="L", fill=True)
    pdf.cell(col2_w, 9.0, "", border=1, align="C", fill=True)
    pdf.cell(col3_w, 9.0, "Importe  ", border=1, align="R", fill=True, new_x="LMARGIN", new_y="NEXT")

    transferencia_str = format_ars(liq.get("transferencia", 0)) if liq.get("transferencia", 0) > 0 else ""
    aguinaldo_str = format_ars(liq.get("importe_aguinaldo", 0)) if liq.get("importe_aguinaldo", 0) > 0 else ""
    aguinaldo_qty = "Si" if liq.get("importe_aguinaldo", 0) > 0 else ""

    if tipo == "planta":
        noche_val_txt = format_ars(liq.get("valor_turno_noche", 15000)).replace("$ ", "$")
        pct_asis = format_num(liq.get("porcentaje_asistencia", 10))
        pct_sup = format_num(liq.get("porcentaje_supervision", 15))
        body_rows = [
            ("Dias Normales Trabajados", str(liq.get("dias_normales_trabajados", 0)), format_ars(liq.get("importe_dias_normales", 0))),
            ("Sabados y Feriados Trabajados", str(liq.get("sabados_feriados_trabajados", 0)), format_ars(liq.get("importe_sabados_feriados", 0))),
            ("Feriados", str(liq.get("feriados", 0)), format_ars(liq.get("importe_feriados", 0))),
            ("Transferencia", transferencia_str, ""),
            ("Aguinaldo", aguinaldo_qty, aguinaldo_str),
            ("Horas Extras Trabajadas", format_num(liq.get("horas_extras", 0)), format_ars(liq.get("importe_horas_extras", 0))),
            (f"{noche_val_txt} por Turno Noche", str(liq.get("turnos_noche", 0)), format_ars(liq.get("importe_turnos_noche", 0))),
            (f"Asistencia Perfecta ({pct_asis}% Basico)", "Si" if liq.get("asistencia_perfecta") else "No", format_ars(liq.get("importe_asistencia", 0))),
            (f"Tareas de Supervision ({pct_sup}% Basico)", "Si" if liq.get("supervision") else "No", format_ars(liq.get("importe_supervision", 0))),
        ]
    elif tipo == "encargado":
        body_rows = [
            ("Sueldo Mensual", "", format_ars(liq.get("importe_dias_normales", 0))),
            ("Combustible", "", format_ars(liq.get("combustible", 0))),
            ("Telefono", "", format_ars(liq.get("telefono", 0))),
        ]
        if liq.get("sabados_feriados_trabajados", 0) > 0:
            body_rows.append(("Sabados y Feriados Trabajados", str(liq.get("sabados_feriados_trabajados", 0)), format_ars(liq.get("importe_sabados_feriados", 0))))
        body_rows.extend([
            ("Transferencia", transferencia_str, ""),
            ("Aguinaldo", aguinaldo_qty, aguinaldo_str),
        ])
    else:
        body_rows = [
            ("Sueldo Mensual", "", format_ars(liq.get("importe_dias_normales", 0))),
        ]
        if liq.get("sabados_feriados_trabajados", 0) > 0:
            body_rows.append(("Sabados y Feriados Trabajados", str(liq.get("sabados_feriados_trabajados", 0)), format_ars(liq.get("importe_sabados_feriados", 0))))
        body_rows.extend([
            ("Transferencia", transferencia_str, ""),
            ("Aguinaldo", aguinaldo_qty, aguinaldo_str),
        ])

    for idx, (label, mid, amt) in enumerate(body_rows):
        pdf.set_x(margin_x)
        fill = idx % 2 == 1
        pdf.set_fill_color(248, 250, 252) if fill else pdf.set_fill_color(255, 255, 255)
        pdf.set_font("Helvetica", "", 10)
        pdf.set_text_color(15, 23, 42)
        pdf.cell(col1_w, row_h, f"  {_latin1(label)}", border=1, align="L", fill=fill)
        align_mid = "R" if mid.startswith("$") else "C"
        mid_pad = f"{_latin1(mid)}  " if align_mid == "R" else _latin1(mid)
        pdf.cell(col2_w, row_h, mid_pad, border=1, align=align_mid, fill=fill)
        pdf.cell(col3_w, row_h, f"{_latin1(amt)}  " if amt else "", border=1, align="R", fill=fill, new_x="LMARGIN", new_y="NEXT")

    # Sub-Total row
    pdf.set_x(margin_x)
    pdf.set_fill_color(241, 245, 249)
    pdf.set_font("Helvetica", "B", 10.5)
    pdf.set_text_color(15, 23, 42)
    pdf.cell(col1_w + col2_w, 9.0, "  Sub-Total", border=1, align="L", fill=True)
    pdf.cell(col3_w, 9.0, f"{_latin1(format_ars(liq.get('subtotal', 0)))}  ", border=1, align="R", fill=True, new_x="LMARGIN", new_y="NEXT")

    # Blank spacer row
    pdf.set_x(margin_x)
    pdf.set_fill_color(255, 255, 255)
    pdf.cell(total_w, 4.5, "", border="LR", new_x="LMARGIN", new_y="NEXT")

    # Adelantos / Descuentos row
    adelantos_lbl = _latin1(liq.get("adelantos_label", "Adelantos: $0"))
    desc_val = -abs(int(round(liq.get("total_descuentos", 0))))
    desc_str = format_ars(desc_val) if desc_val != 0 else "$ 0"

    pdf.set_x(margin_x)
    pdf.set_fill_color(254, 242, 242)
    pdf.set_font("Helvetica", "B", 10)
    pdf.set_text_color(15, 23, 42)
    pdf.cell(col1_w + col2_w, 9.0, f"  {adelantos_lbl}", border=1, align="L", fill=True)
    pdf.set_text_color(185, 28, 28)
    pdf.cell(col3_w, 9.0, f"{_latin1(desc_str)}  ", border=1, align="R", fill=True, new_x="LMARGIN", new_y="NEXT")

    # Breakdown hint under deductions (subtle, small font)
    parts_desc = []
    if liq.get("transferencia", 0) > 0:
        parts_desc.append(f"Transferencia: {format_ars(liq['transferencia'])}")
    if liq.get("total_adelantos", 0) > 0:
        parts_desc.append(f"Adelantos: {format_ars(liq['total_adelantos'])}")
    if liq.get("importe_sabados_ya_pagados", 0) > 0:
        parts_desc.append(f"Sab./Fer. ya pagados: {format_ars(liq['importe_sabados_ya_pagados'])}")

    pdf.set_x(margin_x)
    pdf.set_fill_color(255, 255, 255)
    pdf.set_font("Helvetica", "I", 8)
    pdf.set_text_color(100, 116, 139)
    hint_text = ("  Detalle descuentos: " + "  |  ".join(parts_desc)) if parts_desc else ""
    pdf.cell(total_w, 6.0, _latin1(hint_text), border="LR", align="L", new_x="LMARGIN", new_y="NEXT")

    # Final Total row
    pdf.set_x(margin_x)
    pdf.set_fill_color(241, 193, 3)  # DAO Gold
    pdf.set_text_color(15, 23, 42)
    pdf.set_font("Helvetica", "B", 12)
    pdf.cell(col1_w + col2_w, 10.5, "  Total", border=1, align="L", fill=True)
    pdf.cell(col3_w, 10.5, f"{_latin1(format_ars(liq.get('total_a_pagar', 0)))}  ", border=1, align="R", fill=True, new_x="LMARGIN", new_y="NEXT")

    # Optional note
    nota = (liq.get("notas") or "").strip()
    if nota:
        pdf.ln(5)
        pdf.set_x(margin_x)
        pdf.set_font("Helvetica", "I", 9)
        pdf.set_text_color(71, 85, 105)
        pdf.multi_cell(total_w, 5.5, _latin1(f"Observaciones: {nota}"))


def generate_single_receipt_pdf(liq):
    """Returns (pdf_bytes, suggested_filename)."""
    pdf = FPDF(orientation="P", unit="mm", format="A4")
    _draw_receipt_on_pdf(pdf, liq)
    buf = bytes(pdf.output())
    mes_tag = _safe_filename(format_mes_corto(liq.get("mes", "")))
    emp_tag = _safe_filename(liq.get("empleado_nombre", "Empleado"))
    filename = f"Recibo_{emp_tag}_{mes_tag}.pdf"
    return buf, filename


def generate_month_combined_pdf(liquidaciones, mes):
    """Returns (pdf_bytes, suggested_filename) with one receipt per page."""
    pdf = FPDF(orientation="P", unit="mm", format="A4")
    for liq in liquidaciones:
        _draw_receipt_on_pdf(pdf, liq)
    buf = bytes(pdf.output())
    mes_tag = _safe_filename(format_mes_corto(mes))
    return buf, f"Recibos_RRHH_{mes_tag}.pdf"


def generate_month_zip_pdfs(liquidaciones, mes):
    """Returns (zip_bytes, suggested_filename) containing individual PDFs for WhatsApp."""
    mem = io.BytesIO()
    with zipfile.ZipFile(mem, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for liq in liquidaciones:
            pdf_bytes, pdf_name = generate_single_receipt_pdf(liq)
            zf.writestr(pdf_name, pdf_bytes)
    mem.seek(0)
    mes_tag = _safe_filename(format_mes_corto(mes))
    return mem.getvalue(), f"Recibos_WhatsApp_{mes_tag}.zip"
