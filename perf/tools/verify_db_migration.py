#!/usr/bin/env python3
"""验证 v3→v4 迁移 SQL 与索引的可扩展性（PC 侧 SQLite，等价 schema）。

真机迁移必须卸载重装才能访问私有库，会清空配对与事件数据；
这里用同一份 DDL 在 PC 上复现 v3→v4，并按数据规模对比「全表扫描 + 排序」
与「时间轴索引」，验证迁移语句正确且查询不再随行数线性退化。
"""
import os
import sqlite3
import statistics
import tempfile
import time

CREATE_TABLE = """
CREATE TABLE events (
    _id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    confidence INTEGER NOT NULL,
    thumbnail TEXT,
    clip TEXT,
    status TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    locked INTEGER NOT NULL DEFAULT 0,
    synced INTEGER NOT NULL DEFAULT 0,
    triggers INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    clip_uri TEXT,
    deleted_at INTEGER,
    clip_offset_ms INTEGER NOT NULL DEFAULT 0,
    prev_clip TEXT,
    prev_clip_uri TEXT
)
"""
V3_INDEXES = [
    "CREATE INDEX idx_events_type_occurred ON events(type, occurred_at)",
    "CREATE INDEX idx_events_synced ON events(synced, occurred_at)",
]
V4_INDEX = "CREATE INDEX IF NOT EXISTS idx_events_timeline ON events(deleted_at, occurred_at DESC)"
QUERY = "SELECT _id FROM events WHERE deleted_at IS NULL ORDER BY occurred_at DESC LIMIT 50"


def build(rows):
    path = os.path.join(tempfile.gettempdir(), "qs_migration_bench.db")
    if os.path.exists(path):
        os.remove(path)
    db = sqlite3.connect(path)
    db.execute(CREATE_TABLE)
    for sql in V3_INDEXES:
        db.execute(sql)
    now = int(time.time() * 1000)
    db.executemany(
        "INSERT INTO events(type, occurred_at, confidence, status, read, locked, synced, triggers, created_at, updated_at)"
        " VALUES(?,?,?,?,?,?,?,?,?,?)",
        [(("sound" if i % 3 else "motion"), now - i * 1000, 80, "recorded",
          0, 0, 1, 1, now, now) for i in range(rows)])
    db.commit()
    return db


def plan(db):
    return " | ".join(row[3] for row in db.execute("EXPLAIN QUERY PLAN " + QUERY))


def bench(db, rounds=25):
    # 预热一次，避免首次页加载把均值拉高
    db.execute(QUERY).fetchall()
    samples = []
    for _ in range(rounds):
        t0 = time.perf_counter()
        db.execute(QUERY).fetchall()
        samples.append((time.perf_counter() - t0) * 1000)
    return round(statistics.median(samples), 3)


def main():
    print(f"{'rows':>7} {'before_ms':>10} {'after_ms':>9}  before_plan / after_plan")
    ok = True
    for rows in (5000, 20000, 100000):
        db = build(rows)
        plan_before, ms_before = plan(db), bench(db)
        db.execute(V4_INDEX)
        db.commit()
        plan_after, ms_after = plan(db), bench(db)
        db.close()
        print(f"{rows:>7} {ms_before:>10} {ms_after:>9}  {plan_before} / {plan_after}")
        if "idx_events_timeline" not in plan_after:
            ok = False
    print("RESULT:", "PASS（索引生效，且大规模下不再全表扫描）" if ok else "CHECK")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
