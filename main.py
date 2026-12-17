"""Bharat web server: source-backed semantic search via Param 2 embeddings."""
from __future__ import annotations

import json
import math
import os
import sqlite3
from contextlib import contextmanager
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

import httpx
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator

BASE_DIR = Path(__file__).resolve().parent
CATALOGUE_PATH = BASE_DIR / "data" / "schemes.json"

def load_env_file() -> None:
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))

load_env_file()
DB_PATH = Path(os.getenv("BHARAT_DB_PATH", str(BASE_DIR / "data" / "bharat.db")))
PARAM_URL = os.getenv("PARAM_API_URL", "https://api-3cf4b59f.bharatgen.com/v1/embeddings")
MODEL = "param2-embedding"
QUERY_INSTRUCTION = "Retrieve text based on user query."
QUERY_LANGUAGE_NAMES = {
    "en": "English", "as": "Assamese", "bn": "Bengali", "brx": "Bodo", "doi": "Dogri",
    "gu": "Gujarati", "hi": "Hindi", "kn": "Kannada", "ks": "Kashmiri", "kok": "Konkani",
    "mai": "Maithili", "ml": "Malayalam", "mni": "Manipuri (Meitei)", "mr": "Marathi",
    "ne": "Nepali", "or": "Odia", "pa": "Punjabi", "sa": "Sanskrit", "sat": "Santali",
    "sd": "Sindhi", "ta": "Tamil", "te": "Telugu", "ur": "Urdu",
}
MAX_QUERY_CHARS = 1000
MAX_RESULTS = 20

app = FastAPI(title="Bharat", version="1.0.0", docs_url="/api/docs", redoc_url=None)
allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "BHARAT_ALLOWED_ORIGINS",
        "http://127.0.0.1:8765,http://localhost:8765",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")

@contextmanager
def db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    try:
        yield con
        con.commit()
    finally:
        con.close()

@app.on_event("startup")
def initialize_db():
    with db() as con:
        con.execute("""CREATE TABLE IF NOT EXISTS schemes (
          id TEXT PRIMARY KEY, title TEXT NOT NULL, department TEXT, category TEXT NOT NULL,
          scope TEXT NOT NULL, state TEXT, description TEXT NOT NULL,
          benefits TEXT NOT NULL, eligibility TEXT NOT NULL, required_documents TEXT NOT NULL,
          application_steps TEXT NOT NULL, official_url TEXT, source_url TEXT NOT NULL,
          source_org TEXT NOT NULL, source_language TEXT NOT NULL, verification_status TEXT NOT NULL,
          last_verified_at TEXT NOT NULL, embedding TEXT NOT NULL, dimension INTEGER NOT NULL
        )""")
        columns = {row[1] for row in con.execute("PRAGMA table_info(schemes)").fetchall()}
        if "verification_status" not in columns:
            con.execute("ALTER TABLE schemes ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified'")

class SchemeIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9._-]+$")
    title: str = Field(min_length=1, max_length=240)
    department: str | None = Field(default=None, max_length=200)
    category: str = Field(min_length=1, max_length=80)
    scope: str = Field(pattern=r"^(central|state)$")
    state: str | None = Field(default=None, max_length=100)
    description: str = Field(min_length=1, max_length=5000)
    benefits: list[str] = Field(default_factory=list, max_length=30)
    eligibility: list[str] = Field(default_factory=list, max_length=40)
    required_documents: list[str] = Field(default_factory=list, max_length=40)
    application_steps: list[str] = Field(default_factory=list, max_length=40)
    official_url: HttpUrl | None = None
    source_url: HttpUrl
    source_org: str = Field(min_length=1, max_length=200)
    source_language: str = Field(min_length=2, max_length=12)
    verification_status: Literal["verified"]
    last_verified_at: date

    @field_validator("source_url", "official_url")
    @classmethod
    def require_https(cls, value):
        if value is not None and value.scheme != "https":
            raise ValueError("Source and official links must use HTTPS")
        return value

@lru_cache(maxsize=1)
def catalogue_records() -> tuple[SchemeIn, ...]:
    payload = json.loads(CATALOGUE_PATH.read_text(encoding="utf-8-sig"))
    if not isinstance(payload, dict) or not isinstance(payload.get("records"), list):
        raise RuntimeError("The bundled scheme catalogue must contain a records array.")
    return tuple(SchemeIn.model_validate(record) for record in payload["records"])

class SearchRequest(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    query: str = Field(min_length=1, max_length=MAX_QUERY_CHARS)
    query_language: str | None = Field(default=None, max_length=12)
    state: str | None = Field(default=None, max_length=100)
    category: str | None = Field(default=None, max_length=80)
    scope: str | None = Field(default=None, pattern=r"^(central|state)$")
    limit: int = Field(default=10, ge=1, le=MAX_RESULTS)

    @field_validator("query_language")
    @classmethod
    def supported_query_language(cls, value):
        if value is not None and value not in QUERY_LANGUAGE_NAMES:
            raise ValueError("Select a supported query language or use automatic detection")
        return value

class ImportRequest(BaseModel):
    records: list[SchemeIn] = Field(min_length=1, max_length=500)

async def embed(text: str, *, query: bool, query_language: str | None = None) -> list[float]:
    api_key = os.getenv("PARAM_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Search service is not configured: PARAM_API_KEY is missing on the server.")
    body: dict[str, Any] = {"model": MODEL, "input": text}
    if query:
        instruction = QUERY_INSTRUCTION
        if query_language:
            instruction += f" The query is written in {QUERY_LANGUAGE_NAMES[query_language]}."
        body["instruction"] = instruction
    timeout = httpx.Timeout(20.0, connect=5.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(PARAM_URL, headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}, json=body)
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="Embedding provider timed out. Please try again.")
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Embedding provider could not be reached.")
    if response.status_code in (401, 403):
        raise HTTPException(status_code=502, detail="Embedding provider rejected the server credential. Check the server configuration.")
    if response.status_code == 429:
        raise HTTPException(status_code=503, detail="Embedding provider rate limit reached. Try again shortly.")
    if response.status_code >= 500:
        raise HTTPException(status_code=502, detail="Embedding provider is temporarily unavailable.")
    if response.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"Embedding provider returned HTTP {response.status_code}.")
    try:
        payload = response.json()
        vector = payload["data"][0]["embedding"]
        if not isinstance(vector, list) or not vector:
            raise ValueError("empty embedding")
        vector = [float(x) for x in vector]
        if any(not math.isfinite(x) for x in vector):
            raise ValueError("non-finite embedding value")
    except (ValueError, TypeError, KeyError, IndexError):
        raise HTTPException(status_code=502, detail="Embedding provider returned an unsupported or malformed response. No results were shown.")
    return vector

def searchable(record: SchemeIn) -> str:
    fields = [record.title, record.department or "", record.category, record.description,
              *record.benefits, *record.eligibility, *record.required_documents, *record.application_steps]
    return "\n".join(x.strip() for x in fields if x and x.strip())

@app.get("/")
def home():
    return FileResponse(BASE_DIR / "static" / "index.html")

@app.get("/api/health")
def health():
    with db() as con:
        indexed_count = con.execute("SELECT COUNT(*) FROM schemes WHERE verification_status='verified'").fetchone()[0]
    return {
        "status": "ok",
        "model": MODEL,
        "provider_configured": bool(os.getenv("PARAM_API_KEY", "").strip()),
        "catalogue_records": len(catalogue_records()),
        "indexed_records": indexed_count,
    }

@app.get("/api/v1/schemes")
def list_schemes(state: str | None = None, category: str | None = None, scope: str | None = None):
    records = all_public_records()
    if state:
        records = [r for r in records if r["scope"] == "central" or (r["state"] or "").casefold() == state.casefold()]
    if category:
        records = [r for r in records if r["category"].casefold() == category.casefold()]
    if scope:
        records = [r for r in records if r["scope"] == scope]
    return {"total": len(records), "schemes": records}

@app.get("/api/v1/states")
def states():
    values = sorted({record["state"] for record in all_public_records() if record["state"]}, key=str.casefold)
    return {"states": values}

@app.post("/api/v1/schemes/by-ids")
def schemes_by_ids(body: dict[str, list[str]]):
    ids = body.get("ids", [])
    if len(ids) > 200:
        raise HTTPException(status_code=422, detail="At most 200 saved record IDs are allowed")
    if not ids:
        return {"schemes": []}
    saved_ids = set(ids)
    return {
        "schemes": [record for record in all_public_records() if record["id"] in saved_ids]
    }

@app.get("/api/v1/categories")
def categories():
    values = sorted({record["category"] for record in all_public_records()}, key=str.casefold)
    return {"categories": values}

@app.get("/api/v1/schemes/{scheme_id}")
def get_scheme(scheme_id: str):
    record = next((item for item in all_public_records() if item["id"] == scheme_id), None)
    if record is None:
        raise HTTPException(status_code=404, detail="Scheme not found")
    return record

def public_record(row: sqlite3.Row, score: float | None):
    data = dict(row)
    for key in ("benefits", "eligibility", "required_documents", "application_steps"):
        data[key] = json.loads(data[key])
    data.pop("embedding", None); data.pop("dimension", None)
    if score is not None:
        data["similarity_score"] = round(score, 6)
    return data

def all_public_records() -> list[dict[str, Any]]:
    records = {record.id: record.model_dump(mode="json") for record in catalogue_records()}
    with db() as con:
        rows = con.execute("SELECT * FROM schemes WHERE verification_status='verified'").fetchall()
    for row in rows:
        records[row["id"]] = public_record(row, None)
    return sorted(records.values(), key=lambda record: record["title"].casefold())

@app.post("/api/v1/search")
async def search(request: SearchRequest):
    query_vector = await embed(request.query, query=True, query_language=request.query_language)
    conditions, params = [], []
    if request.state:
        conditions.append("(state=? OR scope='central')"); params.append(request.state)
    if request.category:
        conditions.append("category=?"); params.append(request.category)
    if request.scope:
        conditions.append("scope=?"); params.append(request.scope)
    conditions.insert(0, "verification_status='verified'")
    sql = "SELECT * FROM schemes WHERE " + " AND ".join(conditions)
    with db() as con:
        rows = con.execute(sql, params).fetchall()
    ranked = []
    for row in rows:
        doc_vector = json.loads(row["embedding"])
        if len(doc_vector) != len(query_vector) or row["dimension"] != len(query_vector):
            continue
        # BharatGen documents normalized embeddings and dot-product similarity.
        score = sum(a * b for a, b in zip(query_vector, doc_vector))
        if math.isfinite(score):
            ranked.append((score, row))
    ranked.sort(key=lambda x: x[0], reverse=True)
    return {"results": [public_record(row, score) for score, row in ranked[:request.limit]],
            "total_candidates": len(ranked), "warnings": [] if ranked else ["No matching records are currently in the verified catalogue."]}

@app.post("/api/v1/admin/schemes")
async def import_schemes(body: ImportRequest, authorization: str | None = Header(default=None)):
    admin_key = os.getenv("BHARAT_ADMIN_KEY", "").strip()
    if not admin_key:
        raise HTTPException(status_code=503, detail="Catalogue import is disabled until BHARAT_ADMIN_KEY is configured on the server.")
    if authorization != f"Bearer {admin_key}":
        raise HTTPException(status_code=401, detail="Invalid administrator credential")
    if not os.getenv("PARAM_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="Indexing is unavailable until PARAM_API_KEY is configured on the server.")
    with db() as con:
        for record in body.records:
            vector = await embed(searchable(record), query=False)
            existing = con.execute("SELECT dimension FROM schemes WHERE id=?", (record.id,)).fetchone()
            if existing and existing[0] != len(vector):
                raise HTTPException(status_code=409, detail=f"Embedding dimension changed for record {record.id}; reindex the catalogue consistently.")
            con.execute("""INSERT INTO schemes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
              ON CONFLICT(id) DO UPDATE SET title=excluded.title,department=excluded.department,
              category=excluded.category,scope=excluded.scope,state=excluded.state,description=excluded.description,
              benefits=excluded.benefits,eligibility=excluded.eligibility,required_documents=excluded.required_documents,
              application_steps=excluded.application_steps,official_url=excluded.official_url,source_url=excluded.source_url,
              source_org=excluded.source_org,source_language=excluded.source_language,verification_status=excluded.verification_status,last_verified_at=excluded.last_verified_at,
              embedding=excluded.embedding,dimension=excluded.dimension""",
              (record.id, record.title, record.department, record.category, record.scope, record.state, record.description,
               json.dumps(record.benefits, ensure_ascii=False), json.dumps(record.eligibility, ensure_ascii=False),
               json.dumps(record.required_documents, ensure_ascii=False), json.dumps(record.application_steps, ensure_ascii=False),
               str(record.official_url) if record.official_url else None, str(record.source_url), record.source_org,
               record.source_language, record.verification_status, record.last_verified_at.isoformat(), json.dumps(vector), len(vector)))
    return {"imported": len(body.records), "model": MODEL}

@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception):
    # Keep provider credentials and request bodies out of error responses.
    from fastapi.responses import JSONResponse
    return JSONResponse(status_code=500, content={"detail": "Unexpected server error. Check server logs."})
