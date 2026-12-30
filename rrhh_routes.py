import os
import io
import json
import time
import uuid
import threading
from functools import wraps
from datetime import datetime
from flask import Blueprint, request, jsonify, send_from_directory, send_file, session
from rrhh_calc import (
    calculate_liquidacion,
    summarize_planilla_dias,
    scan_planilla_with_gemini,
    scan_comprobante_adelanto_with_gemini,
    get_weekdays_in_month,
)
from pdf_gen import (
    generate_single_receipt_pdf,
    generate_month_combined_pdf,
    generate_month_zip_pdfs,
)

ALLOWED_RRHH_USERS = {"admin", "luciano"}


def get_default_rrhh_data():
    config = {
        "dias_normales_mes": 22,
        "horas_diarias_planta": 9,
        "valor_turno_noche": 15000,
        "porcentaje_asistencia_perfecta": 10,
        "porcentaje_supervision": 15,
        "multiplicador_hora_extra": 2,
        "gemini_api_key": "",
        "gemini_model": "auto",
    }
    categorias = [
        {"id": 1, "nombre": "Aprendiz", "sueldo_basico": 662195, "valor_sabado": 30000, "tipo_calculo": "planta", "horas_diarias": 9},
        {"id": 2, "nombre": "1°", "sueldo_basico": 794634, "valor_sabado": 35000, "tipo_calculo": "planta", "horas_diarias": 9},
        {"id": 3, "nombre": "2°", "sueldo_basico": 993292, "valor_sabado": 40000, "tipo_calculo": "planta", "horas_diarias": 9},
        {"id": 4, "nombre": "3°", "sueldo_basico": 1103658, "valor_sabado": 45000, "tipo_calculo": "planta", "horas_diarias": 9},
        {"id": 5, "nombre": "4°", "sueldo_basico": 1214024, "valor_sabado": 50000, "tipo_calculo": "planta", "horas_diarias": 9},
        {"id": 6, "nombre": "Chofer", "sueldo_basico": 1103652, "valor_sabado": 40000, "tipo_calculo": "fijo", "horas_diarias": 9},
        {"id": 7, "nombre": "Encargado", "sueldo_basico": 2190210, "valor_sabado": 60000, "tipo_calculo": "encargado", "horas_diarias": 9},
        {"id": 8, "nombre": "Admin 4 Hs", "sueldo_basico": 679853, "valor_sabado": 0, "tipo_calculo": "fijo", "horas_diarias": 4},
        {"id": 9, "nombre": "DAO", "sueldo_basico": 3600000, "valor_sabado": 0, "tipo_calculo": "fijo", "horas_diarias": 9},
    ]
    return {
        "config": config,
        "categorias": categorias,
        "historial_escalas": {
            datetime.now().strftime("%Y-%m"): [dict(c) for c in categorias],
        },
        "empleados": [],
        "adelantos": [],
        "liquidaciones": [],
    }


def ensure_rrhh_schema(root_data):
    """Ensures root_data['rrhh'] exists with all required subkeys without touching existing plant data."""
    defaults = get_default_rrhh_data()
    changed = False
    if "rrhh" not in root_data or not isinstance(root_data["rrhh"], dict):
        root_data["rrhh"] = defaults
        return root_data["rrhh"], True
    rrhh = root_data["rrhh"]
    for key in ("config", "categorias", "historial_escalas", "empleados", "adelantos", "liquidaciones"):
        if key not in rrhh:
            if key == "historial_escalas":
                cur_mes = datetime.now().strftime("%Y-%m")
                rrhh[key] = {cur_mes: [dict(c) for c in rrhh.get("categorias", defaults["categorias"])]}
            else:
                rrhh[key] = defaults[key]
            changed = True
    for ck, cv in defaults["config"].items():
        if ck not in rrhh["config"]:
            rrhh["config"][ck] = cv
            changed = True
    return rrhh, changed


def create_rrhh_blueprint(load_root_data, save_root_data, upload_folder, module_dir):
    bp = Blueprint("rrhh", __name__)

    def next_id(items):
        return max((int(i.get("id", 0)) for i in items), default=0) + 1

    def save_escala_snapshot(rrhh, mes=None):
        mes_key = (mes or datetime.now().strftime("%Y-%m")).strip()
        if "historial_escalas" not in rrhh or not isinstance(rrhh["historial_escalas"], dict):
            rrhh["historial_escalas"] = {}
        rrhh["historial_escalas"][mes_key] = [dict(c) for c in rrhh.get("categorias", [])]

    def load_rrhh():
        root = load_root_data()
        rrhh, changed = ensure_rrhh_schema(root)
        if changed:
            save_root_data(root)
        return root, rrhh

    def rrhh_only(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = (session.get("username") or "").strip().lower()
            if user not in ALLOWED_RRHH_USERS:
                return jsonify({"error": "Acceso restringido exclusivamente a Administrador / Luciano."}), 403
            return fn(*args, **kwargs)
        return wrapper

    # --- ASYNC SCAN JOB HELPERS (prevents Nginx/Gunicorn 504 timeouts on AI calls) ---
    def _job_path(job_id):
        safe_id = "".join(ch for ch in str(job_id) if ch.isalnum())
        return os.path.join(upload_folder, f".job_{safe_id}.json")

    def _write_job(job_id, payload):
        os.makedirs(upload_folder, exist_ok=True)
        path = _job_path(job_id)
        tmp = f"{path}.{uuid.uuid4().hex}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp, path)

    def _cleanup_old_jobs():
        try:
            now = time.time()
            for fname in os.listdir(upload_folder):
                if fname.startswith(".job_") and fname.endswith(".json"):
                    fpath = os.path.join(upload_folder, fname)
                    if now - os.path.getmtime(fpath) > 3600:
                        os.remove(fpath)
        except Exception:
            pass

    @bp.route("/api/rrhh/scan-job/<job_id>", methods=["GET"])
    @rrhh_only
    def api_scan_job_status(job_id):
        path = _job_path(job_id)
        if not os.path.exists(path):
            return jsonify({"error": "Trabajo de lectura no encontrado o expirado"}), 404
        try:
            with open(path, "r", encoding="utf-8") as f:
                job_data = json.load(f)
            return jsonify(job_data)
        except Exception as e:
            return jsonify({"status": "processing", "detail": str(e)}), 200

    # --- MODULE STATIC FILES (PROTECTED) ---
    @bp.route("/rrhh-module/")
    @bp.route("/rrhh-module/<path:filename>")
    @rrhh_only
    def serve_rrhh_module(filename="index.html"):
        return send_from_directory(module_dir, filename)

    # --- 1. CONFIG ---
    @bp.route("/api/rrhh/config", methods=["GET", "PUT"])
    @rrhh_only
    def api_config():
        root, rrhh = load_rrhh()
        if request.method == "GET":
            cfg = dict(rrhh["config"])
            cfg["has_gemini_key"] = bool(cfg.get("gemini_api_key", "").strip())
            return jsonify(cfg)
        payload = request.json or {}
        cfg = rrhh["config"]
        for field, cast in [
            ("dias_normales_mes", int),
            ("horas_diarias_planta", float),
            ("valor_turno_noche", float),
            ("porcentaje_asistencia_perfecta", float),
            ("porcentaje_supervision", float),
            ("multiplicador_hora_extra", float),
        ]:
            if field in payload and payload[field] not in (None, ""):
                cfg[field] = cast(payload[field])
        if "gemini_api_key" in payload:
            cfg["gemini_api_key"] = str(payload["gemini_api_key"] or "").strip()
        if "gemini_model" in payload:
            cfg["gemini_model"] = str(payload["gemini_model"] or "auto").strip()
        save_root_data(root)
        res = dict(cfg)
        res["has_gemini_key"] = bool(cfg.get("gemini_api_key", "").strip())
        return jsonify({"success": True, "config": res})

    # --- 1B. EXPORT / IMPORT RRHH BACKUP JSON ---
    @bp.route("/api/rrhh/export-json", methods=["GET"])
    @rrhh_only
    def api_rrhh_export():
        _, rrhh = load_rrhh()
        return jsonify(rrhh)

    @bp.route("/api/rrhh/import-json", methods=["POST"])
    @rrhh_only
    def api_rrhh_import():
        payload = request.json
        if not isinstance(payload, dict) or "categorias" not in payload or "empleados" not in payload:
            return jsonify({"error": "Archivo JSON de RRHH no válido (debe contener categorias y empleados)"}), 400
        root, _ = load_rrhh()
        # Accept either standalone rrhh_data.json or full backup with "rrhh" key
        incoming = payload["rrhh"] if "rrhh" in payload and isinstance(payload["rrhh"], dict) else payload
        root["rrhh"] = incoming
        ensure_rrhh_schema(root)
        save_root_data(root)
        return jsonify({
            "success": True,
            "empleados": len(root["rrhh"]["empleados"]),
            "categorias": len(root["rrhh"]["categorias"]),
            "liquidaciones": len(root["rrhh"]["liquidaciones"]),
        })

    # --- 2. CATEGORIAS ---
    @bp.route("/api/rrhh/categorias", methods=["GET", "POST"])
    @rrhh_only
    def api_categorias():
        root, rrhh = load_rrhh()
        if request.method == "GET":
            return jsonify(rrhh["categorias"])
        payload = request.json or {}
        nombre = str(payload.get("nombre") or "").strip()
        if not nombre:
            return jsonify({"error": "El nombre de la categoría es obligatorio"}), 400
        tipo_calculo = str(payload.get("tipo_calculo") or "planta").strip().lower()
        if tipo_calculo not in ("planta", "fijo", "encargado"):
            tipo_calculo = "planta"
        new_cat = {
            "id": next_id(rrhh["categorias"]),
            "nombre": nombre,
            "sueldo_basico": round(float(payload.get("sueldo_basico") or 0)),
            "valor_sabado": round(float(payload.get("valor_sabado") or 0)),
            "tipo_calculo": tipo_calculo,
            "horas_diarias": float(payload.get("horas_diarias") or 9),
        }
        rrhh["categorias"].append(new_cat)
        save_escala_snapshot(rrhh)
        save_root_data(root)
        return jsonify({"success": True, "categoria": new_cat})

    @bp.route("/api/rrhh/categorias/<int:cat_id>", methods=["PUT", "DELETE"])
    @rrhh_only
    def api_categoria_single(cat_id):
        root, rrhh = load_rrhh()
        cats = rrhh["categorias"]
        cat = next((c for c in cats if c["id"] == cat_id), None)
        if not cat:
            return jsonify({"error": "Categoría no encontrada"}), 404

        if request.method == "DELETE":
            in_use = [e["nombre"] for e in rrhh["empleados"] if e.get("categoria_id") == cat_id]
            if in_use:
                return jsonify({
                    "error": f"No se puede eliminar porque está asignada a: {', '.join(in_use)}. Cambiá primero su categoría."
                }), 400
            rrhh["categorias"] = [c for c in cats if c["id"] != cat_id]
            save_root_data(root)
            return jsonify({"success": True})

        payload = request.json or {}
        if "nombre" in payload and str(payload["nombre"]).strip():
            cat["nombre"] = str(payload["nombre"]).strip()
        if "sueldo_basico" in payload and payload["sueldo_basico"] not in (None, ""):
            cat["sueldo_basico"] = round(float(payload["sueldo_basico"]))
        if "valor_sabado" in payload and payload["valor_sabado"] not in (None, ""):
            cat["valor_sabado"] = round(float(payload["valor_sabado"]))
        if "tipo_calculo" in payload and payload["tipo_calculo"] in ("planta", "fijo", "encargado"):
            cat["tipo_calculo"] = payload["tipo_calculo"]
        if "horas_diarias" in payload and payload["horas_diarias"] not in (None, ""):
            cat["horas_diarias"] = float(payload["horas_diarias"])
        save_escala_snapshot(rrhh)
        save_root_data(root)
        return jsonify({"success": True, "categoria": cat})

    @bp.route("/api/rrhh/categorias/aumento-masivo", methods=["POST"])
    @rrhh_only
    def api_categorias_aumento():
        root, rrhh = load_rrhh()
        payload = request.json or {}
        porcentaje = float(payload.get("porcentaje") or 0)
        incluir_sabado = bool(payload.get("incluir_sabado", False))
        solo_planta = bool(payload.get("solo_planta", False))
        mes_vigencia = str(payload.get("mes_vigencia") or datetime.now().strftime("%Y-%m")).strip()
        if porcentaje == 0:
            return jsonify({"error": "Ingresá un porcentaje distinto de 0"}), 400

        factor = 1.0 + (porcentaje / 100.0)
        updated_count = 0
        for c in rrhh["categorias"]:
            if solo_planta and c.get("tipo_calculo") != "planta":
                continue
            c["sueldo_basico"] = round(float(c["sueldo_basico"]) * factor)
            if incluir_sabado and float(c.get("valor_sabado") or 0) > 0:
                c["valor_sabado"] = round(float(c["valor_sabado"]) * factor)
            updated_count += 1
        save_escala_snapshot(rrhh, mes_vigencia)
        save_root_data(root)
        return jsonify({"success": True, "updated": updated_count, "categorias": rrhh["categorias"]})

    @bp.route("/api/rrhh/escalas-historicas", methods=["GET", "POST"])
    @rrhh_only
    def api_escalas_historicas():
        root, rrhh = load_rrhh()
        hist = rrhh.get("historial_escalas") or {}
        if request.method == "GET":
            mes = (request.args.get("mes") or "").strip()
            if mes:
                if mes in hist:
                    return jsonify({"mes_aplicado": mes, "exacta": True, "categorias": hist[mes]})
                prev_months = sorted([m for m in hist.keys() if m <= mes], reverse=True)
                if prev_months:
                    chosen = prev_months[0]
                    return jsonify({"mes_aplicado": chosen, "exacta": False, "categorias": hist[chosen]})
                return jsonify({"mes_aplicado": None, "exacta": False, "categorias": rrhh["categorias"]})
            ordered = [{"mes": m, "categorias": hist[m]} for m in sorted(hist.keys(), reverse=True)]
            return jsonify(ordered)

        payload = request.json or {}
        mes = str(payload.get("mes") or "").strip()
        if not mes:
            return jsonify({"error": "Seleccioná el mes para guardar la escala"}), 400
        cats = payload.get("categorias")
        if isinstance(cats, list) and len(cats) > 0:
            rrhh.setdefault("historial_escalas", {})[mes] = cats
        else:
            save_escala_snapshot(rrhh, mes)
        save_root_data(root)
        return jsonify({"success": True, "mes": mes, "categorias": rrhh["historial_escalas"][mes]})

    @bp.route("/api/rrhh/escalas-historicas/<mes>", methods=["DELETE"])
    @rrhh_only
    def api_escala_historica_delete(mes):
        root, rrhh = load_rrhh()
        hist = rrhh.get("historial_escalas") or {}
        if mes not in hist:
            return jsonify({"error": "Escala no encontrada"}), 404
        del hist[mes]
        rrhh["historial_escalas"] = hist
        save_root_data(root)
        return jsonify({"success": True})

    # --- 3. EMPLEADOS ---
    @bp.route("/api/rrhh/empleados", methods=["GET", "POST"])
    @rrhh_only
    def api_empleados():
        root, rrhh = load_rrhh()
        cats_map = {c["id"]: c for c in rrhh["categorias"]}
        if request.method == "GET":
            enriched = []
            for e in rrhh["empleados"]:
                cat = cats_map.get(e.get("categoria_id"))
                enriched.append({
                    **e,
                    "categoria_nombre": cat["nombre"] if cat else "Sin categoría",
                    "tipo_calculo": cat["tipo_calculo"] if cat else "planta",
                    "sueldo_basico": cat["sueldo_basico"] if cat else 0,
                    "valor_sabado": cat["valor_sabado"] if cat else 0,
                })
            return jsonify(enriched)

        payload = request.json or {}
        nombre = str(payload.get("nombre") or "").strip()
        if not nombre:
            return jsonify({"error": "El nombre del empleado es obligatorio"}), 400
        cat_id = int(payload.get("categoria_id") or 0)
        if cat_id not in cats_map:
            return jsonify({"error": "Seleccioná una categoría válida"}), 400

        new_emp = {
            "id": next_id(rrhh["empleados"]),
            "nombre": nombre,
            "categoria_id": cat_id,
            "registrado": bool(payload.get("registrado", False)),
            "cobra_supervision": bool(payload.get("cobra_supervision", False)),
            "activo": bool(payload.get("activo", True)),
            "notas": str(payload.get("notas") or "").strip(),
        }
        rrhh["empleados"].append(new_emp)
        save_root_data(root)
        return jsonify({"success": True, "empleado": new_emp})

    @bp.route("/api/rrhh/empleados/<int:emp_id>", methods=["PUT", "DELETE"])
    @rrhh_only
    def api_empleado_single(emp_id):
        root, rrhh = load_rrhh()
        emp = next((e for e in rrhh["empleados"] if e["id"] == emp_id), None)
        if not emp:
            return jsonify({"error": "Empleado no encontrado"}), 404

        if request.method == "DELETE":
            rrhh["empleados"] = [e for e in rrhh["empleados"] if e["id"] != emp_id]
            save_root_data(root)
            return jsonify({"success": True})

        payload = request.json or {}
        if "nombre" in payload and str(payload["nombre"]).strip():
            emp["nombre"] = str(payload["nombre"]).strip()
        if "categoria_id" in payload and payload["categoria_id"] not in (None, ""):
            emp["categoria_id"] = int(payload["categoria_id"])
        if "registrado" in payload:
            emp["registrado"] = bool(payload["registrado"])
        if "cobra_supervision" in payload:
            emp["cobra_supervision"] = bool(payload["cobra_supervision"])
        if "activo" in payload:
            emp["activo"] = bool(payload["activo"])
        if "notas" in payload:
            emp["notas"] = str(payload["notas"] or "").strip()
        save_root_data(root)
        return jsonify({"success": True, "empleado": emp})

    # --- 4. ADELANTOS ---
    @bp.route("/api/rrhh/adelantos", methods=["GET", "POST"])
    @rrhh_only
    def api_adelantos():
        root, rrhh = load_rrhh()
        emps_map = {e["id"]: e for e in rrhh["empleados"]}

        if request.method == "GET":
            mes = (request.args.get("mes") or "").strip()
            emp_id = (request.args.get("empleado_id") or "").strip()
            items = rrhh["adelantos"]
            if mes:
                items = [a for a in items if a.get("mes") == mes]
            if emp_id:
                items = [a for a in items if str(a.get("empleado_id")) == emp_id]
            items = sorted(items, key=lambda x: (x.get("fecha") or "", x.get("id", 0)), reverse=True)
            enriched = [
                {**a, "empleado_nombre": emps_map.get(a.get("empleado_id"), {}).get("nombre", "Empleado eliminado")}
                for a in items
            ]
            return jsonify(enriched)

        payload = request.json or {}
        emp_id = int(payload.get("empleado_id") or 0)
        if emp_id not in emps_map:
            return jsonify({"error": "Seleccioná un empleado válido"}), 400
        monto = round(float(payload.get("monto") or 0))
        if monto <= 0:
            return jsonify({"error": "El monto del adelanto debe ser mayor a 0"}), 400
        fecha = str(payload.get("fecha") or datetime.now().strftime("%Y-%m-%d")).strip()
        mes = str(payload.get("mes") or fecha[:7]).strip()
        nota = str(payload.get("nota") or "").strip()
        forma_pago = str(payload.get("forma_pago") or "efectivo").strip().lower()
        if forma_pago not in ("efectivo", "transferencia"):
            forma_pago = "efectivo"
        comprobante_url = str(payload.get("comprobante_url") or "").strip()

        new_ad = {
            "id": next_id(rrhh["adelantos"]),
            "empleado_id": emp_id,
            "mes": mes,
            "fecha": fecha,
            "monto": monto,
            "nota": nota,
            "forma_pago": forma_pago,
            "comprobante_url": comprobante_url,
        }
        rrhh["adelantos"].append(new_ad)
        save_root_data(root)
        return jsonify({"success": True, "adelanto": {**new_ad, "empleado_nombre": emps_map[emp_id]["nombre"]}})

    @bp.route("/api/rrhh/adelantos/scan-comprobante", methods=["POST"])
    @rrhh_only
    def api_scan_comprobante_adelanto():
        _, rrhh = load_rrhh()
        api_key = rrhh["config"].get("gemini_api_key", "").strip()
        if not api_key:
            return jsonify({
                "error": "Falta configurar tu API Key de Gemini. Andá a Configuración RRHH, pegá tu clave y volvé a subir el PDF.",
                "needs_api_key": True,
            }), 400

        if "file" not in request.files:
            return jsonify({"error": "No se recibió ningún comprobante"}), 400
        file = request.files["file"]
        if not file.filename:
            return jsonify({"error": "Nombre de archivo vacío"}), 400

        ext = os.path.splitext(file.filename)[1].lower()
        mime_map = {
            ".pdf": "application/pdf",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
        }
        if ext not in mime_map:
            return jsonify({"error": "Formato no soportado. Subí un archivo PDF o una imagen (JPG, PNG, WEBP)."}), 400

        os.makedirs(upload_folder, exist_ok=True)
        filename = f"rrhh_adelanto_{uuid.uuid4().hex}{ext}"
        filepath = os.path.join(upload_folder, filename)
        file.save(filepath)

        empleados_copy = [dict(e) for e in rrhh["empleados"]]
        preferred_model = rrhh["config"].get("gemini_model", "auto")
        orig_filename = file.filename
        mime_type = mime_map[ext]

        job_id = uuid.uuid4().hex
        _cleanup_old_jobs()
        _write_job(job_id, {"status": "processing", "comprobante_url": f"/uploads/{filename}"})

        def _worker():
            try:
                result = scan_comprobante_adelanto_with_gemini(
                    filepath,
                    mime_type=mime_type,
                    api_key=api_key,
                    empleados_lista=empleados_copy,
                    preferred_model=preferred_model,
                )
                _write_job(job_id, {
                    "status": "done",
                    "result": {
                        "success": True,
                        "comprobante_url": f"/uploads/{filename}",
                        "comprobante_nombre": orig_filename,
                        **result,
                    },
                })
            except Exception as e:
                _write_job(job_id, {
                    "status": "error",
                    "error": f"No se pudo leer el comprobante con Gemini: {str(e)}",
                    "comprobante_url": f"/uploads/{filename}",
                })

        threading.Thread(target=_worker, daemon=True).start()
        return jsonify({"success": True, "async": True, "job_id": job_id, "comprobante_url": f"/uploads/{filename}"}), 202

    @bp.route("/api/rrhh/adelantos/<int:ad_id>", methods=["DELETE"])
    @rrhh_only
    def api_adelanto_delete(ad_id):
        root, rrhh = load_rrhh()
        initial = len(rrhh["adelantos"])
        rrhh["adelantos"] = [a for a in rrhh["adelantos"] if a["id"] != ad_id]
        if len(rrhh["adelantos"]) == initial:
            return jsonify({"error": "Adelanto no encontrado"}), 404
        save_root_data(root)
        return jsonify({"success": True})

    # --- 5. LIQUIDACIONES ---
    @bp.route("/api/rrhh/liquidaciones", methods=["GET", "POST"])
    @rrhh_only
    def api_liquidaciones():
        root, rrhh = load_rrhh()
        if request.method == "GET":
            mes = (request.args.get("mes") or "").strip()
            emp_id = (request.args.get("empleado_id") or "").strip()
            items = rrhh["liquidaciones"]
            if mes:
                items = [l for l in items if l.get("mes") == mes]
            if emp_id:
                items = [l for l in items if str(l.get("empleado_id")) == emp_id]
            items = sorted(items, key=lambda x: (x.get("mes", ""), x.get("empleado_nombre", "")))
            return jsonify(items)

        payload = request.json or {}
        emp_id = int(payload.get("empleado_id") or 0)
        mes = str(payload.get("mes") or "").strip()
        if not mes:
            return jsonify({"error": "El mes es obligatorio (YYYY-MM)"}), 400

        emp = next((e for e in rrhh["empleados"] if e["id"] == emp_id), None)
        if not emp:
            return jsonify({"error": "Empleado no encontrado"}), 404
        cat = next((c for c in rrhh["categorias"] if c["id"] == emp.get("categoria_id")), None)
        if not cat:
            return jsonify({"error": "El empleado no tiene una categoría asignada"}), 400

        if "adelantos_lista" not in payload:
            payload["adelantos_lista"] = [
                {"id": a["id"], "fecha": a["fecha"], "monto": a["monto"], "nota": a.get("nota", "")}
                for a in rrhh["adelantos"]
                if a.get("empleado_id") == emp_id and a.get("mes") == mes
            ]

        calc = calculate_liquidacion(payload, cat, emp, rrhh["config"])

        existing = next(
            (l for l in rrhh["liquidaciones"] if l.get("empleado_id") == emp_id and l.get("mes") == mes),
            None,
        )
        if existing:
            liq_id = existing["id"]
            updated = {
                "id": liq_id,
                "empleado_id": emp_id,
                "mes": mes,
                "foto_planilla": payload.get("foto_planilla", existing.get("foto_planilla", "")),
                "dias_planilla": payload.get("dias_planilla", existing.get("dias_planilla", [])),
                "notas": str(payload.get("notas") or "").strip(),
                "updated_at": datetime.now().isoformat(timespec="seconds"),
                **calc,
            }
            for idx, l in enumerate(rrhh["liquidaciones"]):
                if l["id"] == liq_id:
                    rrhh["liquidaciones"][idx] = updated
                    break
            save_root_data(root)
            return jsonify({"success": True, "liquidacion": updated})

        new_liq = {
            "id": next_id(rrhh["liquidaciones"]),
            "empleado_id": emp_id,
            "mes": mes,
            "foto_planilla": payload.get("foto_planilla", ""),
            "dias_planilla": payload.get("dias_planilla", []),
            "notas": str(payload.get("notas") or "").strip(),
            "updated_at": datetime.now().isoformat(timespec="seconds"),
            **calc,
        }
        rrhh["liquidaciones"].append(new_liq)
        save_root_data(root)
        return jsonify({"success": True, "liquidacion": new_liq})

    @bp.route("/api/rrhh/liquidaciones/<int:liq_id>", methods=["GET", "DELETE"])
    @rrhh_only
    def api_liquidacion_single(liq_id):
        root, rrhh = load_rrhh()
        liq = next((l for l in rrhh["liquidaciones"] if l["id"] == liq_id), None)
        if not liq:
            return jsonify({"error": "Liquidación no encontrada"}), 404
        if request.method == "GET":
            return jsonify(liq)
        rrhh["liquidaciones"] = [l for l in rrhh["liquidaciones"] if l["id"] != liq_id]
        save_root_data(root)
        return jsonify({"success": True})

    @bp.route("/api/rrhh/liquidaciones/preview", methods=["POST"])
    @rrhh_only
    def api_liquidacion_preview():
        _, rrhh = load_rrhh()
        payload = request.json or {}
        emp_id = int(payload.get("empleado_id") or 0)
        emp = next((e for e in rrhh["empleados"] if e["id"] == emp_id), None)
        cat = next((c for c in rrhh["categorias"] if emp and c["id"] == emp.get("categoria_id")), None)
        calc = calculate_liquidacion(payload, cat, emp, rrhh["config"])
        return jsonify({"success": True, "calculo": calc})

    @bp.route("/api/rrhh/mes-info", methods=["GET"])
    @rrhh_only
    def api_mes_info():
        mes = (request.args.get("mes") or "").strip()
        return jsonify({"mes": mes, "dias_habiles": get_weekdays_in_month(mes)})

    # --- 6. AI PHOTO SCANNER ---
    @bp.route("/api/rrhh/scan-planilla", methods=["POST"])
    @rrhh_only
    def api_scan_planilla():
        _, rrhh = load_rrhh()
        api_key = rrhh["config"].get("gemini_api_key", "").strip()
        if not api_key:
            return jsonify({
                "error": "Falta configurar tu API Key de Gemini. Andá a Configuración RRHH, pegá tu clave y volvé a subir la foto.",
                "needs_api_key": True,
            }), 400

        if "file" not in request.files:
            return jsonify({"error": "No se recibió ninguna foto de planilla"}), 400
        file = request.files["file"]
        if not file.filename:
            return jsonify({"error": "Nombre de archivo vacío"}), 400

        ext = os.path.splitext(file.filename)[1].lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".bmp", ".heic"):
            return jsonify({"error": "Formato no soportado. Subí una foto JPG, PNG o WEBP."}), 400

        os.makedirs(upload_folder, exist_ok=True)
        filename = f"rrhh_planilla_{uuid.uuid4().hex}{ext}"
        filepath = os.path.join(upload_folder, filename)
        file.save(filepath)

        mes_esperado = (request.form.get("mes") or "").strip()
        preferred_model = rrhh["config"].get("gemini_model", "auto")
        empleados_copy = [dict(e) for e in rrhh["empleados"]]

        job_id = uuid.uuid4().hex
        _cleanup_old_jobs()
        _write_job(job_id, {"status": "processing", "foto_url": f"/uploads/{filename}"})

        def _worker():
            try:
                scan_result = scan_planilla_with_gemini(
                    filepath,
                    api_key=api_key,
                    mes_esperado=mes_esperado,
                    preferred_model=preferred_model,
                )
                emp_det = (scan_result.get("empleado_detectado") or "").strip().lower()
                matched_emp_id = None
                if emp_det:
                    for e in empleados_copy:
                        en = e["nombre"].strip().lower()
                        if en == emp_det or en in emp_det or emp_det in en:
                            matched_emp_id = e["id"]
                            break

                _write_job(job_id, {
                    "status": "done",
                    "result": {
                        "success": True,
                        "foto_url": f"/uploads/{filename}",
                        "matched_empleado_id": matched_emp_id,
                        **scan_result,
                    },
                })
            except Exception as e:
                _write_job(job_id, {
                    "status": "error",
                    "error": f"No se pudo leer la planilla con Gemini: {str(e)}",
                    "foto_url": f"/uploads/{filename}",
                })

        threading.Thread(target=_worker, daemon=True).start()
        return jsonify({"success": True, "async": True, "job_id": job_id, "foto_url": f"/uploads/{filename}"}), 202

    @bp.route("/api/rrhh/recalc-dias", methods=["POST"])
    @rrhh_only
    def api_recalc_dias():
        payload = request.json or {}
        dias = payload.get("dias") or []
        return jsonify({"success": True, "resumen": summarize_planilla_dias(dias)})

    # --- 7. PDF EXPORTS ---
    @bp.route("/api/rrhh/liquidaciones/<int:liq_id>/pdf", methods=["GET"])
    @rrhh_only
    def api_liquidacion_pdf(liq_id):
        _, rrhh = load_rrhh()
        liq = next((l for l in rrhh["liquidaciones"] if l["id"] == liq_id), None)
        if not liq:
            return jsonify({"error": "Liquidación no encontrada"}), 404
        pdf_bytes, filename = generate_single_receipt_pdf(liq)
        return send_file(io.BytesIO(pdf_bytes), mimetype="application/pdf", as_attachment=True, download_name=filename)

    @bp.route("/api/rrhh/liquidaciones/pdf-mes", methods=["GET"])
    @rrhh_only
    def api_liquidaciones_pdf_mes():
        _, rrhh = load_rrhh()
        mes = (request.args.get("mes") or "").strip()
        liqs = [l for l in rrhh["liquidaciones"] if not mes or l.get("mes") == mes]
        if not liqs:
            return jsonify({"error": "No hay liquidaciones guardadas para ese mes"}), 404
        liqs.sort(key=lambda x: x.get("empleado_nombre", ""))
        pdf_bytes, filename = generate_month_combined_pdf(liqs, mes or "General")
        return send_file(io.BytesIO(pdf_bytes), mimetype="application/pdf", as_attachment=True, download_name=filename)

    @bp.route("/api/rrhh/liquidaciones/pdf-zip", methods=["GET"])
    @rrhh_only
    def api_liquidaciones_pdf_zip():
        _, rrhh = load_rrhh()
        mes = (request.args.get("mes") or "").strip()
        liqs = [l for l in rrhh["liquidaciones"] if not mes or l.get("mes") == mes]
        if not liqs:
            return jsonify({"error": "No hay liquidaciones guardadas para ese mes"}), 404
        liqs.sort(key=lambda x: x.get("empleado_nombre", ""))
        zip_bytes, filename = generate_month_zip_pdfs(liqs, mes or "General")
        return send_file(io.BytesIO(zip_bytes), mimetype="application/zip", as_attachment=True, download_name=filename)

    # --- 8. DASHBOARD / RESUMEN ---
    @bp.route("/api/rrhh/resumen", methods=["GET"])
    @rrhh_only
    def api_resumen():
        _, rrhh = load_rrhh()
        mes = (request.args.get("mes") or "").strip()
        emp_id = (request.args.get("empleado_id") or "").strip()
        solo_registrados = (request.args.get("registrado") or "").strip().lower()

        liqs = rrhh["liquidaciones"]
        if mes:
            liqs = [l for l in liqs if l.get("mes") == mes]
        if emp_id:
            liqs = [l for l in liqs if str(l.get("empleado_id")) == emp_id]
        if solo_registrados == "si":
            liqs = [l for l in liqs if l.get("registrado")]
        elif solo_registrados == "no":
            liqs = [l for l in liqs if not l.get("registrado")]

        meses_set = {l.get("mes") for l in rrhh["liquidaciones"] if l.get("mes")}
        meses_set.update(a.get("mes") for a in rrhh["adelantos"] if a.get("mes"))
        meses_disponibles = sorted(meses_set, reverse=True)

        totales = {
            "cantidad_recibos": len(liqs),
            "total_bruto": sum(l.get("subtotal", 0) for l in liqs),
            "total_blanco": sum(l.get("monto_blanco", 0) for l in liqs),
            "total_negro": sum(l.get("monto_negro", 0) for l in liqs),
            "total_adelantos": sum(l.get("total_adelantos", 0) for l in liqs),
            "total_sabados_cantidad": sum(l.get("sabados_feriados_trabajados", 0) for l in liqs),
            "total_sabados_monto": sum(l.get("importe_sabados_feriados", 0) for l in liqs),
            "total_horas_extras_cantidad": round(sum(float(l.get("horas_extras", 0)) for l in liqs), 2),
            "total_horas_extras_monto": sum(l.get("importe_horas_extras", 0) for l in liqs),
            "total_turnos_noche": sum(l.get("turnos_noche", 0) for l in liqs),
            "total_combustible": sum(l.get("combustible", 0) for l in liqs),
            "total_telefono": sum(l.get("telefono", 0) for l in liqs),
            "total_a_pagar_en_mano": sum(l.get("total_a_pagar", 0) for l in liqs),
        }

        return jsonify({
            "meses_disponibles": meses_disponibles,
            "totales": totales,
            "liquidaciones": sorted(liqs, key=lambda x: x.get("empleado_nombre", "")),
        })

    return bp
