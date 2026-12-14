# VERSION 1.0 — private practice feedback storage and Discord notification
import os, sqlite3, hmac, json, time, re, hashlib
from pathlib import Path
from datetime import datetime, timezone
from flask import request, jsonify, render_template, abort
import requests

GAMES = {'qb':'QB Passing','switch-stick':'Switch Stick','r2':'R2','user-catch-pick':'User Catch & Pick','knife':'Knife Throw'}
KINDS = {'suggestion','bug','realism','feature','other'}

def register_practice_feedback(app, knife_access):
    def connect():
        path = Path(os.getenv('PRACTICE_FEEDBACK_DB', str(Path(app.instance_path)/'practice_feedback.db')))
        path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('''CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY, created TEXT, epoch REAL, visitor TEXT, practice TEXT, category TEXT, message TEXT, discord TEXT, contact INTEGER, context TEXT, status TEXT DEFAULT 'New', notified INTEGER DEFAULT 0)''')
        db.execute('CREATE INDEX IF NOT EXISTS feedback_rate ON feedback(visitor,epoch)')
        return db
    def admin():
        token = os.getenv('PRACTICE_FEEDBACK_ADMIN_TOKEN','')
        if len(token)<24 or not hmac.compare_digest(request.headers.get('X-Feedback-Token','').encode(),token.encode()): abort(401)
    @app.post('/api/practice-feedback')
    def practice_feedback_submit():
        if request.content_length is None or request.content_length > 12000: return jsonify(error='Invalid request size.'),413
        if not request.is_json or request.headers.get('Sec-Fetch-Site') == 'cross-site': return jsonify(error='Invalid request.'),400
        data=request.get_json(silent=True)
        if not isinstance(data,dict): return jsonify(error='Invalid feedback.'),400
        def field(key,limit):
            v=data.get(key,''); return v.strip()[:limit] if isinstance(v,str) else ''
        game=field('practice',40); kind=field('category',40); msg=field('message',2001); discord=field('discord',100)
        visitor=field('visitor',80)
        if game not in GAMES or kind not in KINDS or not 3<=len(msg)<=2000 or not re.fullmatch(r'[a-zA-Z0-9-]{16,80}',visitor) or field('website',100): return jsonify(error='Please enter valid feedback (3–2000 characters).'),400
        if game=='knife' and not knife_access(): abort(403)
        contact=bool(discord and data.get('contact') is True)
        # No raw IP is stored. Browser identifier is pseudonymous, not verified identity.
        ctx=data.get('context',{}); ctx=ctx if isinstance(ctx,dict) else {}
        ctx={str(k)[:60]:str(v)[:180] for k,v in list(ctx.items())[:30] if isinstance(v,(str,int,float,bool))}
        now=time.time(); db=connect()
        try:
            with db:
                db.execute('BEGIN IMMEDIATE')
                if db.execute('SELECT count(*) FROM feedback WHERE visitor=? AND epoch>?',(visitor,now-3600)).fetchone()[0]>=5 or db.execute('SELECT count(*) FROM feedback WHERE epoch>?',(now-60,)).fetchone()[0]>=30: return jsonify(error='Too many submissions. Try again later.'),429
                cur=db.execute('INSERT INTO feedback(created,epoch,visitor,practice,category,message,discord,contact,context) VALUES(?,?,?,?,?,?,?,?,?)',(datetime.now(timezone.utc).isoformat(),now,visitor,game,kind,msg,discord,int(contact),json.dumps(ctx)))
                fid=cur.lastrowid
            webhook=os.getenv('PRACTICE_FEEDBACK_WEBHOOK_URL','')
            if webhook:
                try:
                    body=f'Practice feedback #{fid} — {GAMES[game]} / {kind}\nDiscord: {discord or "Not provided"} | Contact permitted: {"Yes" if contact else "No"}\n{msg}'
                    response=requests.post(webhook,json={'content':body[:1950], 'allowed_mentions':{'parse':[]}},timeout=5)
                    if response.ok:
                        with db: db.execute('UPDATE feedback SET notified=1 WHERE id=?',(fid,))
                except requests.RequestException: app.logger.warning('Practice feedback Discord delivery failed for #%s',fid)
            return jsonify(ok=True,id=fid)
        finally: db.close()
    @app.get('/admin/practice-feedback')
    def practice_feedback_admin():
        response=app.make_response(render_template('practice_feedback_admin.html')); response.headers['Cache-Control']='no-store'; return response
    @app.get('/api/admin/practice-feedback')
    def practice_feedback_list():
        admin(); db=connect()
        try: rows=[dict(r) for r in db.execute('SELECT * FROM feedback ORDER BY id DESC LIMIT 1000')]
        finally: db.close()
        response=jsonify(rows); response.headers['Cache-Control']='no-store'; return response
    @app.patch('/api/admin/practice-feedback/<int:fid>')
    def practice_feedback_update(fid):
        admin(); data=request.get_json(silent=True); status=data.get('status') if isinstance(data,dict) else None
        if status not in ('New','Under review','Planned','Implemented','Closed'): return jsonify(error='Invalid status'),400
        db=connect()
        try:
            with db: cur=db.execute('UPDATE feedback SET status=? WHERE id=?',(status,fid))
            return jsonify(ok=True) if cur.rowcount else (jsonify(error='Not found'),404)
        finally: db.close()
