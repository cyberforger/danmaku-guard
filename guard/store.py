from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from pathlib import Path
from typing import Any

from guard.fastpath import normalize_text

GROUP_KEY = """CASE
    WHEN source LIKE 'bilibili/cid/%/segment/%'
        THEN substr(source, 1, instr(source, '/segment/') - 1)
    WHEN source LIKE 'mpv/%' THEN 'mpv/' || episode
    ELSE 'kazumi/' || episode END"""
JOB_COLUMNS = (
    "id,source,episode,state,total,done,kept,hidden,fastpath_hits,duration_ms,error,created,updated"
)


def encode(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def text_key(text: str) -> str:
    return hashlib.sha256(normalize_text(text).encode("utf-8")).hexdigest()


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                episode TEXT NOT NULL,
                profile TEXT NOT NULL,
                state TEXT NOT NULL,
                original TEXT NOT NULL,
                result TEXT,
                total INTEGER NOT NULL,
                done INTEGER NOT NULL DEFAULT 0,
                kept INTEGER NOT NULL DEFAULT 0,
                hidden INTEGER NOT NULL DEFAULT 0,
                fastpath_hits INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                created REAL NOT NULL,
                fetched REAL NOT NULL,
                updated REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS jobs_source ON jobs(source, fetched DESC);
            CREATE TABLE IF NOT EXISTS decisions (
                profile TEXT NOT NULL,
                hash TEXT NOT NULL,
                label TEXT NOT NULL,
                saved_at REAL NOT NULL DEFAULT 0,
                PRIMARY KEY(profile, hash)
            );
            CREATE INDEX IF NOT EXISTS decisions_age ON decisions(saved_at);
            CREATE INDEX IF NOT EXISTS jobs_age ON jobs(state, updated);
        """)
        self.db.execute("UPDATE jobs SET state='queued' WHERE state='processing'")
        self.db.commit()

    def close(self) -> None:
        self.db.close()

    def submit(self, source: str, episode: str, payload: dict, profile: str) -> dict:
        identifier = hashlib.sha256((source + encode(payload["comments"])).encode()).hexdigest()
        now = time.time()
        self.db.execute(
            """INSERT INTO jobs
               (id,source,episode,profile,state,original,total,created,fetched,updated)
               VALUES (?,?,?,?,'queued',?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET fetched=excluded.fetched""",
            (
                identifier,
                source,
                episode,
                profile,
                encode(payload),
                len(payload["comments"]),
                now,
                now,
                now,
            ),
        )
        self.db.commit()
        return self.get(identifier)  # type: ignore[return-value]

    def get(self, identifier: str) -> dict | None:
        row = self.db.execute("SELECT * FROM jobs WHERE id=?", (identifier,)).fetchone()
        return dict(row) if row else None

    def latest(self, source: str, profile: str, cache_hours: int) -> dict | None:
        row = self.db.execute(
            "SELECT * FROM jobs WHERE source=? AND profile=? AND fetched>? "
            "ORDER BY fetched DESC LIMIT 1",
            (source, profile, time.time() - cache_hours * 3600),
        ).fetchone()
        return dict(row) if row else None

    def next_job(self) -> dict | None:
        # Prioritize the most recently opened episode so episode-switching in Kazumi isn't blocked.
        row = self.db.execute(
            "SELECT * FROM jobs WHERE state='queued' ORDER BY fetched DESC LIMIT 1"
        ).fetchone()
        if not row:
            return None
        self.db.execute(
            "UPDATE jobs SET state='processing',error=NULL,updated=? WHERE id=?",
            (time.time(), row["id"]),
        )
        self.db.commit()
        return self.get(row["id"])

    def decisions(self, profile: str, texts: list[str]) -> dict[str, str]:
        found: dict[str, str] = {}
        keys = [text_key(text) for text in texts]
        labels: dict[str, str] = {}
        for start in range(0, len(keys), 400):
            batch = keys[start : start + 400]
            placeholders = ",".join("?" for _ in batch)
            rows = self.db.execute(
                f"SELECT hash,label FROM decisions WHERE profile=? AND hash IN ({placeholders})",
                [profile, *batch],
            ).fetchall()
            labels.update({row["hash"]: row["label"] for row in rows})
        for text, key in zip(texts, keys, strict=True):
            if key in labels:
                found[text] = labels[key]
        return found

    def save_decisions(self, profile: str, texts: list[str], labels: list[str]) -> None:
        now = time.time()
        self.db.executemany(
            "INSERT OR REPLACE INTO decisions(profile,hash,label,saved_at) VALUES (?,?,?,?)",
            [
                (profile, text_key(text), label, now)
                for text, label in zip(texts, labels, strict=True)
            ],
        )
        self.db.commit()

    def prune(self, days: int) -> dict[str, int]:
        cutoff = time.time() - days * 86400
        with self.db:
            jobs = self.db.execute(
                "DELETE FROM jobs WHERE state IN ('ready','failed') AND updated<=?", (cutoff,)
            ).rowcount
            decisions = 0
            if self.db.execute(
                "SELECT 1 FROM decisions WHERE saved_at<=? LIMIT 1", (cutoff,)
            ).fetchone():
                self.db.execute(
                    """CREATE TEMP TABLE IF NOT EXISTS protected_decisions (
                        profile TEXT, hash TEXT, PRIMARY KEY(profile, hash))"""
                )
                self.db.execute("DELETE FROM protected_decisions")
                for job in self.db.execute("SELECT profile,original FROM jobs").fetchall():
                    keys = {text_key(c["m"]) for c in json.loads(job["original"])["comments"]}
                    self.db.executemany(
                        "INSERT OR IGNORE INTO protected_decisions VALUES (?,?)",
                        [(job["profile"], key) for key in keys],
                    )
                decisions = self.db.execute(
                    """DELETE FROM decisions WHERE saved_at<=?
                       AND NOT EXISTS (SELECT 1 FROM protected_decisions p
                           WHERE p.profile=decisions.profile AND p.hash=decisions.hash)""",
                    (cutoff,),
                ).rowcount
                self.db.execute("DELETE FROM protected_decisions")
        return {"jobs": jobs, "decisions": decisions}

    def compact_if_idle(self) -> bool:
        if self.db.execute(
            "SELECT 1 FROM jobs WHERE state IN ('queued','processing') LIMIT 1"
        ).fetchone():
            return False
        self.db.execute("VACUUM")
        self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return True

    def pending_count(self) -> int:
        return self.db.execute(
            "SELECT COUNT(*) FROM jobs WHERE state IN ('queued','processing')"
        ).fetchone()[0]

    def summary_stats(self) -> dict[str, int]:
        row = self.db.execute(
            """SELECT
                COALESCE(SUM(CASE WHEN state='ready' THEN kept ELSE 0 END), 0) AS total_kept,
                COALESCE(SUM(CASE WHEN state='ready' THEN hidden ELSE 0 END), 0) AS total_hidden,
                COALESCE(SUM(CASE WHEN state='ready' THEN total ELSE 0 END), 0) AS total_processed,
                COALESCE(SUM(CASE WHEN state='ready' THEN fastpath_hits ELSE 0 END), 0)
                    AS total_fastpath,
                COALESCE(AVG(CASE WHEN state='ready' AND duration_ms>0 THEN duration_ms END), 0)
                    AS avg_duration_ms,
                COALESCE(SUM(CASE WHEN state='ready' THEN 1 ELSE 0 END), 0) AS ready_jobs
               FROM jobs"""
        ).fetchone()
        return {
            "total_kept": int(row["total_kept"]),
            "total_hidden": int(row["total_hidden"]),
            "total_processed": int(row["total_processed"]),
            "total_fastpath": int(row["total_fastpath"]),
            "avg_duration_ms": int(round(row["avg_duration_ms"])),
            "ready_jobs": int(row["ready_jobs"]),
        }

    def progress(self, identifier: str, profile: str, done: int, fastpath_hits: int = 0) -> None:
        self.db.execute(
            "UPDATE jobs SET done=?,fastpath_hits=?,updated=? "
            "WHERE id=? AND profile=? AND state='processing'",
            (done, fastpath_hits, time.time(), identifier, profile),
        )
        self.db.commit()

    def finish(
        self,
        identifier: str,
        profile: str,
        payload: dict,
        kept: int,
        fastpath_hits: int,
        duration_ms: int,
    ) -> None:
        self.db.execute(
            """UPDATE jobs SET state='ready',result=?,done=total,kept=?,hidden=total-?,
               fastpath_hits=?,duration_ms=?,error=NULL,updated=?
               WHERE id=? AND profile=? AND state='processing'""",
            (
                encode(payload),
                kept,
                kept,
                fastpath_hits,
                duration_ms,
                time.time(),
                identifier,
                profile,
            ),
        )
        self.db.commit()

    def fail(self, identifier: str, profile: str, message: str) -> None:
        self.db.execute(
            "UPDATE jobs SET state='failed',error=?,updated=? "
            "WHERE id=? AND profile=? AND state='processing'",
            (message, time.time(), identifier, profile),
        )
        self.db.commit()

    def reconfigure(self, profile: str) -> None:
        self.db.execute(
            """UPDATE jobs SET profile=?,state='queued',result=NULL,done=0,kept=0,
               hidden=0,fastpath_hits=0,duration_ms=0,error=NULL,updated=? WHERE profile<>?""",
            (profile, time.time(), profile),
        )
        self.db.commit()

    def retry(self, identifier: str) -> bool:
        cursor = self.db.execute(
            "UPDATE jobs SET state='queued',error=NULL,updated=? WHERE id=? AND state='failed'",
            (time.time(), identifier),
        )
        self.db.commit()
        return cursor.rowcount == 1

    def list_jobs(self) -> list[dict]:
        rows = self.db.execute(
            f"SELECT {JOB_COLUMNS} FROM jobs ORDER BY created DESC LIMIT 100"
        ).fetchall()
        return [dict(row) for row in rows]

    def job_groups(self, view: str, search: str, page: int, page_size: int) -> dict:
        grouping = f"""WITH grouped AS (
            SELECT {GROUP_KEY} AS key, COUNT(*) AS segments, SUM(total) AS total,
                SUM(done) AS done, SUM(kept) AS kept, SUM(hidden) AS hidden,
                SUM(fastpath_hits) AS fastpath_hits,
                SUM(duration_ms) AS duration_ms,
                MAX(updated) AS updated,
                SUM(state='queued') AS queued, SUM(state='processing') AS processing,
                SUM(state='failed') AS failed,
                CASE
                    WHEN source LIKE 'bilibili/cid/%/segment/%' THEN 'bilibili'
                    WHEN source LIKE 'mpv/%' THEN 'mpv'
                    ELSE 'kazumi' END AS origin,
                CASE
                    WHEN source LIKE 'bilibili/cid/%/segment/%'
                        THEN 'B站 ' || substr({GROUP_KEY}, 14)
                    WHEN source LIKE 'mpv/%' THEN 'MPV ' || episode
                    ELSE 'Kazumi ' || episode END AS episode
            FROM jobs GROUP BY key)"""
        active = "(queued+processing+failed)>0"
        counts = self.db.execute(
            grouping
            + f"""SELECT
                COALESCE(SUM({active}),0) AS current,
                COALESCE(SUM(NOT ({active})),0) AS history FROM grouped"""
        ).fetchone()
        literal = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        where = f"WHERE {'NOT ' if view == 'history' else ''}({active})"
        where += " AND episode LIKE ? ESCAPE '\\'"
        parameters = [f"%{literal}%"]
        total = self.db.execute(
            grouping + "SELECT COUNT(*) FROM grouped " + where, parameters
        ).fetchone()[0]
        pages = max(1, (total + page_size - 1) // page_size)
        page = min(max(1, page), pages)
        rows = self.db.execute(
            grouping
            + "SELECT * FROM grouped "
            + where
            + " ORDER BY updated DESC, key LIMIT ? OFFSET ?",
            [*parameters, page_size, (page - 1) * page_size],
        ).fetchall()
        items = []
        for row in rows:
            item = dict(row)
            item["state"] = next(
                (state for state in ("processing", "queued", "failed") if item[state]), "ready"
            )
            items.append(item)
        return {
            "items": items,
            "total": total,
            "page": page,
            "pages": pages,
            "page_size": page_size,
            "counts": dict(counts),
        }

    def group_jobs(self, group: str, page: int, page_size: int) -> dict:
        where = f"WHERE {GROUP_KEY}=?"
        total = self.db.execute("SELECT COUNT(*) FROM jobs " + where, (group,)).fetchone()[0]
        pages = max(1, (total + page_size - 1) // page_size)
        page = min(max(1, page), pages)
        rows = self.db.execute(
            f"SELECT {JOB_COLUMNS} FROM jobs "
            + where
            + " ORDER BY created DESC,id LIMIT ? OFFSET ?",
            (group, page_size, (page - 1) * page_size),
        ).fetchall()
        return {
            "items": [dict(row) for row in rows],
            "total": total,
            "page": page,
            "pages": pages,
            "page_size": page_size,
        }

    def refresh_source(self, identifier: str) -> bool:
        job = self.get(identifier)
        if not job:
            return False
        self.db.execute("UPDATE jobs SET fetched=0 WHERE source=?", (job["source"],))
        self.db.commit()
        return True
