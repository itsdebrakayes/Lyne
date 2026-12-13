"""End-to-end test of the one-retake flow in assess-impl-api (Software Implementation Specialist).

Synthetic @example.test identities only. It holds no answers: the code it submits is the starter
files with a marker comment, and the written answers are filler sentences.

Usage: python3 supabase/tests/assess/impl_retake.py BASE_URL REVIEWER_JSON [LOCAL_DB_URL]
  BASE_URL       .../functions/v1/assess-impl-api
  REVIEWER_JSON  path to {"email", "password"} of a synthetic reviewer on a local or test database
  LOCAL_DB_URL   optional; a local database only. Counts rows directly (one grant, two sessions),
                 compares autosave, check-run snapshots and submissions, and confirms the QA
                 assessment's tables are untouched.
Afterwards run clean-synthetic-impl.sql on that database.
"""
import base64, json, os, subprocess, sys, threading, time, urllib.error, urllib.request

BASE = sys.argv[1].rstrip("/")
REVIEWER = json.load(open(sys.argv[2]))
DB = sys.argv[3] if len(sys.argv) > 3 else None
RESULTS = []


def call(method, path, body=None, token=None, timeout=90):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers={"Content-Type": "application/json", "Origin": "http://localhost:8080"})
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if raw else None), raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw), raw
        except Exception:
            return e.code, None, raw


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))


def tok():
    return base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")


def rid():
    return base64.urlsafe_b64encode(os.urandom(12)).decode().rstrip("=").replace("-", "x").replace("_", "y")


def psql(q):
    return subprocess.run(["psql", DB, "-Atc", q], capture_output=True, text=True, check=True).stdout.strip()


def parallel(fn, n):
    out = [None] * n
    threads = [threading.Thread(target=lambda i=i: out.__setitem__(i, fn(i))) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return out


# ---------- setup ----------
st, me, raw = call("POST", "/review/login", REVIEWER)
check("reviewer signs in", st == 200, raw[:200])
R = me["token"]
st, content, _ = call("GET", "/content")
parts = {p["id"]: p for p in content["parts"]}
EDITABLE = {pid: [f["name"] for f in p["files"] if f["editable"]] for pid, p in parts.items() if p["files"]}
STARTERS = {f["name"]: f["starter"] for p in content["parts"] for f in p["files"] if f["editable"]}
TRIAGE_FIELDS = parts["1b"]["written"]["fields"]
HANDOFF_FIELD = parts["handoff"]["written"]["fields"][0]
qa_sessions_before = psql("select count(*) from assess.sessions") if DB else None


def filler(n, label):
    text = f"Synthetic {label} for the retake test. "
    while len(text) < n + 10:
        text += "This sentence only pads the answer to the required length. "
    return text.strip()


def work(label):
    files = {n: v + f"\n// synthetic retake test: {label}\n" for n, v in STARTERS.items()}
    triage = {f["id"]: filler(f["minChars"], f"{label} {f['id']}") for f in TRIAGE_FIELDS}
    handoff = filler(HANDOFF_FIELD["minChars"], f"{label} handoff")
    return files, triage, handoff


def save(token, seq, files, triage, handoff, part="handoff"):
    return call("PUT", "/session/draft", {"seq": seq, "draft": {"part": part, "file": None, "files": files, "triage": triage, "handoff": handoff, "simSteps": []}}, token=token)


def run_all(token, files):
    out = {}
    for part in ("1a", "2a", "2b"):
        st, r, raw = call("POST", "/run", {"part": part, "files": {n: files[n] for n in EDITABLE[part]}, "clientRunId": rid()}, token=token)
        out[part] = (st, r)
    return out


def submit(token, files, triage, handoff):
    return call("POST", "/submit", {"files": files, "triage": triage, "handoff": handoff, "clientSubmitId": rid()}, token=token, timeout=120)


def start(person, token):
    return call("POST", "/session/start", {"token": token, "name": person["name"], "email": person["email"]})


tag = rid()[:8]
A = {"name": f"Synthetic Retake Candidate {tag[:4]}", "email": f"retake.a.{tag.lower()}@example.test"}
B = {"name": f"Synthetic Retake Second {tag[4:]}", "email": f"retake.b.{tag.lower()}@example.test"}
for p in (A, B):
    st, _, raw = call("POST", "/review/invites", p, token=R)
    check(f"invite {p['email'].split('.')[1]}", st == 200, raw[:200])

# ---------- attempt 1 for A, and B's only attempt ----------
t1 = tok()
st, s1, raw = start(A, t1)
check("A attempt 1 starts", st == 200 and s1.get("attempt") == 1 and not s1["submitted"], raw[:200])
files1, triage1, handoff1 = work("attempt one")
st, sv, raw = save(t1, 1, files1, triage1, handoff1)
check("A attempt 1 autosaves", st == 200 and sv["saved"], raw[:200])
runs1 = run_all(t1, files1)
check("A attempt 1 check runs", all(s == 200 and r["status"] == "done" for s, r in runs1.values()), str({k: v[0] for k, v in runs1.items()}))
st, sub1, raw = submit(t1, files1, triage1, handoff1)
check("A attempt 1 submits", st == 200 and not sub1["repeated"], raw[:200])
R1 = sub1["receipt"]["receiptCode"]

tb = tok()
st, sb, raw = start(B, tb)
filesB, triageB, handoffB = work("second candidate")
save(tb, 1, filesB, triageB, handoffB)
run_all(tb, filesB)
st, subB, raw = submit(tb, filesB, triageB, handoffB)
check("B submits", st == 200 and not subB["repeated"], raw[:200])
RB = subB["receipt"]["receiptCode"]


def overview():
    return call("GET", "/review/overview", token=R)[1]


def row_for(receipt):
    return next(s for s in overview()["submissions"] if s["receiptCode"] == receipt)


A1 = row_for(R1)
B1 = row_for(RB)
check("attempt 1 listed as attempt 1 with a retake available", A1["attempt"] == 1 and A1["retake"] is None and A1["canGrantRetake"])


def settled_detail(sid):
    for _ in range(60):
        d = call("GET", f"/review/submissions/{sid}", token=R)[1]
        if all(w["status"] != "pending" for w in d["writtenHistory"][-2:]) and len(d["writtenHistory"]) >= 4:
            return d
        time.sleep(1)
    return call("GET", f"/review/submissions/{sid}", token=R)[1]


KEEP = ["receiptCode", "submittedAt", "files", "triage", "handoff", "technicalDetail", "timingDetail", "parts", "beforeAfter", "elapsedSeconds", "assessmentVersion", "rubricVersion", "integrityDetail"]
before1 = settled_detail(A1["id"])
check("attempt 1 holds the submitted code and notes", before1["files"] == files1 and before1["triage"] == triage1 and before1["handoff"] == handoff1)

# ---------- without a grant nothing opens ----------
st, again, raw = start(A, tok())
check("before a grant, signing in again shows the attempt 1 receipt", st == 200 and again["submitted"] and again["receipt"]["receiptCode"] == R1 and again["attempt"] == 1, raw[:200])
if DB:
    check("before a grant, A has one session", psql(f"select count(*) from assess_impl.sessions s join assess_impl.invites i on i.id = s.invite_id where i.email = '{A['email']}'") == "1")

# ---------- only reviewers grant, with a reason ----------
st, _, raw = call("POST", f"/review/submissions/{A1['id']}/retake", {"reason": "Candidate asks for one"}, token=t1)
check("a candidate's own token cannot grant a retake", st == 401, raw[:200])
st, _, raw = call("POST", f"/review/submissions/{A1['id']}/retake", {"reason": "Candidate asks for one"})
check("no token cannot grant a retake", st == 401, raw[:200])
st, _, raw = call("POST", f"/review/submissions/{A1['id']}/retake", {"reason": "short"}, token=R)
check("a grant needs a reason of 10+ characters", st == 400, raw[:200])
st, _, raw = call("POST", "/review/submissions/00000000-0000-4000-8000-000000000000/retake", {"reason": "Synthetic reason for the test"}, token=R)
check("a grant needs a real submission", st == 404, raw[:200])

REASON = "Synthetic test: work appeared missing from the first attempt."
grants = parallel(lambda i: call("POST", f"/review/submissions/{A1['id']}/retake", {"reason": REASON}, token=R), 6)
check("concurrent grant requests all answer", all(g[0] == 200 for g in grants), str([g[0] for g in grants]))
d = grants[0][1]
check("the grant records who, when and why", d["retake"] and d["retake"]["grantedBy"] == REVIEWER["email"] and d["retake"]["reason"] == REASON and d["retake"]["grantedAt"] and d["retake"]["status"] == "not started")
check("attempt 1 no longer offers another grant", d["canGrantRetake"] is False)
audit = call("GET", "/review/audit", token=R)[1]["entries"]
check("one retake.granted audit entry, with the reason", len([e for e in audit if e["action"] == "retake.granted" and e["target"] == A1["id"]]) == 1 and any(e["reason"] == REASON for e in audit if e["action"] == "retake.granted"))
if DB:
    check("concurrent grants made one grant row", psql(f"select count(*) from assess_impl.retake_grants g join assess_impl.invites i on i.id = g.invite_id where i.email = '{A['email']}'") == "1")
    check("a grant cannot be edited", subprocess.run(["psql", DB, "-Atc", f"update assess_impl.retake_grants set reason = 'changed reason here' where original_submission_id = '{A1['id']}'"], capture_output=True, text=True).returncode != 0)

# ---------- the old browser is sent to sign in ----------
st, _, raw = call("GET", "/session", token=t1)
check("attempt 1's browser is told to sign in for the second attempt", st == 401 and "second attempt" in raw, raw[:200])
late = work("late edit to attempt one")
st, _, raw = save(t1, 50, *late)
check("attempt 1's browser cannot save over attempt 1", st == 409, raw[:200])
st, _, raw = call("POST", "/run", {"part": "1a", "files": {n: late[0][n] for n in EDITABLE["1a"]}, "clientRunId": rid()}, token=t1)
check("attempt 1's browser cannot add check runs to attempt 1", st == 409, raw[:200])

# ---------- concurrent sign-ins open one attempt 2 ----------
tokens = [tok() for _ in range(6)]
opened = parallel(lambda i: start(A, tokens[i]), 6)
check("concurrent sign-ins all succeed", all(o[0] == 200 for o in opened), str([o[0] for o in opened]))
starts = {o[1]["startedAt"] for o in opened}
check("concurrent sign-ins land on one attempt 2", len(starts) == 1 and all(o[1]["attempt"] == 2 for o in opened), str(starts))
s2 = opened[0][1]
check("the retake is fresh: no saved work, runs or before-and-after", s2["draftSeq"] == 0 and s2["draft"] == {} and s2["lastRuns"] == {} and s2["runCounts"] == {} and s2["beforeAfter"] == {"before": False, "after": False} and not s2["submitted"] and s2["receipt"] is None)
check("the retake's timer starts at its own sign-in", s2["startedAt"] > sub1["receipt"]["submittedAt"])
if DB:
    check("A has exactly two sessions", psql(f"select string_agg(attempt::text, ',' order by attempt) from assess_impl.sessions s join assess_impl.invites i on i.id = s.invite_id where i.email = '{A['email']}'") == "1,2")

ov = overview()
check("reviewers see the retake in progress", any(p["candidateLabel"] == A["name"] and p["attempt"] == 2 for p in ov["inProgress"]))
check("attempt 1 shows the retake in progress", row_for(R1)["retake"]["status"] == "in progress")
invA = [i for i in ov["invites"] if i["email"] == A["email"]]
check("the invitation is listed once, at its latest attempt", len(invA) == 1 and invA[0]["status"] == "in progress", json.dumps(invA)[:200])

# ---------- work, reload and resume ----------
t2 = tokens[0]
files2, triage2, handoff2 = work("attempt two draft")
st, sv, raw = save(t2, 1, files2, triage2, handoff2, part="2b")
check("the retake autosaves", st == 200 and sv["saved"], raw[:200])
run_all(t2, files2)
st, reload, raw = call("GET", "/session", token=t2)
check("reloading restores the retake and its saved work", st == 200 and reload["attempt"] == 2 and reload["startedAt"] == s2["startedAt"] and reload["draft"]["files"] == files2 and reload["draft"]["triage"] == triage2 and reload["draft"]["handoff"] == handoff2, raw[:200])
st, resumed, raw = start(A, tok())
check("signing in again from another browser resumes the retake", st == 200 and resumed["attempt"] == 2 and resumed["startedAt"] == s2["startedAt"] and resumed["draftSeq"] == 1 and resumed["draft"]["files"] == files2, raw[:200])
check("signing in again keeps the retake's own check runs", set(resumed["lastRuns"]) == {"1a", "2a", "2b"} and resumed["runCounts"] == {"1a": 1, "2a": 1, "2b": 1})
if DB:
    check("still exactly two sessions after resuming", psql(f"select count(*) from assess_impl.sessions s join assess_impl.invites i on i.id = s.invite_id where i.email = '{A['email']}'") == "2")

files2f, triage2f, handoff2f = work("attempt two final")
st, sv, raw = save(t2, 2, files2f, triage2f, handoff2f)
check("the retake autosaves its final work", st == 200 and sv["saved"], raw[:200])
run_all(t2, files2f)
st, sub2, raw = submit(t2, files2f, triage2f, handoff2f)
check("the retake submits with its own receipt", st == 200 and not sub2["repeated"] and sub2["receipt"]["receiptCode"] not in (R1, RB), raw[:200])
R2 = sub2["receipt"]["receiptCode"]

# ---------- both attempts stand apart ----------
A2 = row_for(R2)
check("attempt 2 listed as attempt 2, a retake of attempt 1", A2["attempt"] == 2 and A2["retakeOf"] == {"submissionId": A1["id"], "receiptCode": R1} and not A2["canGrantRetake"])
r1 = row_for(R1)
check("attempt 1 shows the retake submitted", r1["retake"]["status"] == "submitted" and r1["retake"]["receiptCode"] == R2 and r1["retake"]["submissionId"] == A2["id"])
d2 = call("GET", f"/review/submissions/{A2['id']}", token=R)[1]
check("the final submission holds the saved code and notes", d2["files"] == files2f and d2["triage"] == triage2f and d2["handoff"] == handoff2f)
after1 = settled_detail(A1["id"])
check("attempt 1's code, notes, receipt, results and timing are unchanged", all(after1[k] == before1[k] for k in KEEP), str([k for k in KEEP if after1[k] != before1[k]]))
check("attempt 1's grade history is unchanged", after1["writtenHistory"] == before1["writtenHistory"])
check("attempt 1's audit history is kept, with the grant added", after1["audit"][: len(before1["audit"])] == before1["audit"] and any(a["action"] == "retake.granted" for a in after1["audit"]))
st, _, raw = call("POST", f"/review/submissions/{A2['id']}/retake", {"reason": "Synthetic second retake request"}, token=R)
check("a retake cannot be granted on the retake", st == 409, raw[:200])
st, again1, raw = call("POST", f"/review/submissions/{A1['id']}/retake", {"reason": "Synthetic repeated grant request"}, token=R)
check("granting again on attempt 1 adds nothing", st == 200 and again1["retake"]["reason"] == REASON)

st, last, raw = start(A, tok())
check("after the retake, signing in shows the retake's receipt", st == 200 and last["submitted"] and last["receipt"]["receiptCode"] == R2 and last["attempt"] == 2, raw[:200])
st, _, raw = call("GET", "/session", token=t2)
check("the retake's browser still shows its receipt", st == 200, raw[:200])

# ---------- a candidate without a grant still cannot retake ----------
st, b2, raw = start(B, tok())
check("without a grant, B signing in again gets B's receipt", st == 200 and b2["submitted"] and b2["receipt"]["receiptCode"] == RB and b2["attempt"] == 1, raw[:200])
st, _, raw = call("GET", "/session", token=tb)
check("without a grant, B's browser still opens B's receipt", st == 200, raw[:200])
check("B is still listed as one attempt with no retake", row_for(RB)["retake"] is None and row_for(RB)["attempt"] == 1)

# ---------- autosave, check-run snapshots and submissions agree ----------
if DB:
    emails = f"'{A['email']}', '{B['email']}'"
    rows = psql(f"""
      select sub.receipt_code || ':' ||
        (select count(*) from jsonb_object_keys(sub.files) k where sub.files->>k is distinct from ses.draft->'files'->>k) || ':' ||
        (sub.triage is distinct from ses.draft->'triage')::text || ':' || (sub.handoff is distinct from ses.draft->>'handoff')::text || ':' ||
        (select count(*) from jsonb_object_keys(sub.files) k
           where exists (select 1 from assess_impl.run_events r where r.session_id = ses.id and r.files ? k)
             and sub.files->>k is distinct from (select r.files->>k from assess_impl.run_events r where r.session_id = ses.id and r.files ? k order by r.requested_at desc limit 1))
      from assess_impl.submissions sub join assess_impl.sessions ses on ses.id = sub.session_id join assess_impl.invites i on i.id = ses.invite_id
      where i.email in ({emails}) order by sub.submitted_at""").splitlines()
    check("three submissions in all (A twice, B once)", len(rows) == 3, str(rows))
    check("every submission matches its last autosave and last check runs", all(r.split(":", 1)[1] == "0:false:false:0" for r in rows), str(rows))
    check("QA assessment tables untouched", psql("select count(*) from assess.sessions") == qa_sessions_before)

passed = sum(1 for _, ok in RESULTS if ok)
print(f"\n{passed} of {len(RESULTS)} passed")
sys.exit(0 if passed == len(RESULTS) else 1)
