// Medication alarms for the Android app (Capacitor wrapper).
// Reads the medicine list the web app saves in localStorage ("bd-meds-v1") and keeps one
// repeating daily native alarm per medicine and time. In a normal browser or PWA this file
// does nothing, so the website keeps working as before.
(function () {
    'use strict';
    if (window.__bdAlarms) return;
    var Cap = window.Capacitor;
    if (!Cap || typeof Cap.isNativePlatform !== 'function' || !Cap.isNativePlatform()) return;
    // The page does not bundle @capacitor/core, so talk to the native bridge directly.
    function nativePlugin(name) {
        if (Cap.Plugins && Cap.Plugins[name] && typeof Cap.Plugins[name] === 'object' && Object.keys(Cap.Plugins[name]).length) return Cap.Plugins[name];
        var headers = Cap.PluginHeaders || [];
        var found = false;
        for (var i = 0; i < headers.length; i += 1) { if (headers[i].name === name) found = true; }
        if (!found || typeof Cap.nativePromise !== 'function') return null;
        return new Proxy({}, { get: function (_t, method) {
            return function (opts) { return Cap.nativePromise(name, String(method), opts || {}); };
        } });
    }
    var LN = nativePlugin('LocalNotifications');
    var HN = nativePlugin('HealthNative');
    if (!LN) return;

    var MEDS_KEY = 'bd-meds-v1';
    var SIG_KEY = 'bd-alarm-sig-v1';
    var ASKED_KEY = 'bd-alarm-asked-v1';
    var CHANNEL = 'meds-alarm-v1';

    var busy = false, again = false, timer = null;

    function readMeds() {
        try {
            var raw = window.localStorage.getItem(MEDS_KEY);
            var list = raw ? JSON.parse(raw) : [];
            return Array.isArray(list) ? list : [];
        } catch (e) { return []; }
    }

    function hash31(text) {
        var h = 5381;
        for (var i = 0; i < text.length; i += 1) { h = ((h << 5) + h + text.charCodeAt(i)) | 0; }
        h = h & 0x7fffffff;
        return h === 0 ? 1 : h;
    }

    // The desired alarms: one per medicine and time. id is stable for the same medicine and time.
    function desired() {
        var out = {};
        readMeds().forEach(function (m) {
            if (!m || !m.id || !m.name || !Array.isArray(m.times)) return;
            m.times.forEach(function (t) {
                var match = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(String(t));
                if (!match) return;
                var hh = ('0' + match[1]).slice(-2), mm = match[2];
                var id = hash31(m.id + '|' + hh + ':' + mm);
                var dose = m.dose ? ' (' + m.dose + ')' : '';
                var body = 'خد ' + m.name + dose + ' - الساعة ' + hh + ':' + mm;
                out[id] = {
                    id: id,
                    title: 'ميعاد الدواء',
                    body: body,
                    hour: parseInt(hh, 10),
                    minute: parseInt(mm, 10),
                    sig: hash31(body + '|' + hh + mm)
                };
            });
        });
        return out;
    }

    function loadSigs() {
        try { return JSON.parse(window.localStorage.getItem(SIG_KEY) || '{}') || {}; } catch (e) { return {}; }
    }
    function saveSigs(s) { try { window.localStorage.setItem(SIG_KEY, JSON.stringify(s)); } catch (e) { /* ignore */ } }

    // ---- Arabic explanation dialogs ----
    function ask(title, text, okLabel, cancelLabel) {
        return new Promise(function (resolve) {
            var wrap = document.createElement('div');
            wrap.setAttribute('dir', 'rtl');
            wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px;font-family:inherit';
            var box = document.createElement('div');
            box.style.cssText = 'background:#fff;color:#222;border-radius:16px;max-width:420px;width:100%;padding:20px;line-height:1.7;box-shadow:0 8px 32px rgba(0,0,0,.35)';
            var h = document.createElement('div');
            h.style.cssText = 'font-weight:700;font-size:18px;margin-bottom:8px;color:#b3172a';
            h.textContent = title;
            var p = document.createElement('div');
            p.style.cssText = 'font-size:16px;margin-bottom:16px';
            p.textContent = text;
            var row = document.createElement('div');
            row.style.cssText = 'display:flex;gap:10px;justify-content:flex-start';
            function done(v) { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); resolve(v); }
            var ok = document.createElement('button');
            ok.type = 'button';
            ok.textContent = okLabel;
            ok.style.cssText = 'background:#b3172a;color:#fff;border:0;border-radius:10px;padding:12px 18px;font-size:16px;font-weight:700';
            ok.onclick = function () { done(true); };
            var no = document.createElement('button');
            no.type = 'button';
            no.textContent = cancelLabel;
            no.style.cssText = 'background:#eee;color:#333;border:0;border-radius:10px;padding:12px 18px;font-size:16px';
            no.onclick = function () { done(false); };
            row.appendChild(ok); row.appendChild(no);
            box.appendChild(h); box.appendChild(p); box.appendChild(row);
            wrap.appendChild(box);
            (document.body || document.documentElement).appendChild(wrap);
        });
    }

    function ensureChannel() {
        return LN.createChannel({
            id: CHANNEL,
            name: 'مواعيد الأدوية',
            description: 'تنبيهات مواعيد الأدوية اللي سجلتها',
            importance: 5,
            visibility: 1,
            sound: 'med_alarm.wav',
            vibration: true,
            lights: true,
            lightColor: '#B3172A'
        }).catch(function () { /* channel may already exist */ });
    }

    // Ask for notification permission (Android 13+) with an Arabic explanation first.
    function ensureNotificationPermission() {
        return LN.checkPermissions().then(function (st) {
            if (st.display === 'granted') return true;
            var asked = false;
            try { asked = window.localStorage.getItem(ASKED_KEY) === '1'; } catch (e) { /* ignore */ }
            if (st.display === 'denied' && asked) {
                return ask('التنبيهات مقفولة',
                    'علشان التطبيق ينبهك بمواعيد الدواء لازم تسمح بالإشعارات. افتح إعدادات الإشعارات واختار "السماح".',
                    'افتح الإعدادات', 'مش دلوقتي').then(function (go) {
                    if (go && HN && HN.openNotificationSettings) HN.openNotificationSettings();
                    return false;
                });
            }
            return ask('تفعيل تنبيهات الأدوية',
                'التطبيق محتاج إذنك علشان يبعتلك تنبيه بصوت في ميعاد كل دوا، حتى لو التطبيق مقفول أو مفيش نت. هيظهرلك طلب من أندرويد، اختار "السماح".',
                'تمام، فعّل', 'مش دلوقتي').then(function (go) {
                if (!go) return false;
                try { window.localStorage.setItem(ASKED_KEY, '1'); } catch (e) { /* ignore */ }
                return LN.requestPermissions().then(function (r) { return r.display === 'granted'; });
            });
        });
    }

    // Exact alarms (Android 12+): without them the alarm can be late by several minutes.
    function ensureExactAlarm() {
        if (!LN.checkExactNotificationSetting) return Promise.resolve(true);
        return LN.checkExactNotificationSetting().then(function (st) {
            if (st.exact_alarm === 'granted') return true;
            return ask('منبّه بالدقيقة',
                'علشان التنبيه يرن في الميعاد بالظبط بدل ما يتأخر، لازم تسمح للتطبيق بـ "المنبهات والتذكيرات". هتفتحلك شاشة الإعدادات، فعّل الخيار وارجع للتطبيق.',
                'افتح الإعدادات', 'مش دلوقتي').then(function (go) {
                if (go) return LN.changeExactNotificationSetting().then(function () { return false; });
                return false;
            });
        }).catch(function () { return true; });
    }

    function schedule(items) {
        if (!items.length) return Promise.resolve();
        return LN.schedule({
            notifications: items.map(function (a) {
                return {
                    id: a.id,
                    title: a.title,
                    body: a.body,
                    channelId: CHANNEL,
                    sound: 'med_alarm.wav',
                    schedule: { on: { hour: a.hour, minute: a.minute }, allowWhileIdle: true },
                    extra: { kind: 'med' }
                };
            })
        });
    }

    function run() {
        var want = desired();
        var ids = Object.keys(want);
        var sigs = loadSigs();
        return LN.getPending().then(function (res) {
            var pending = {};
            ((res && res.notifications) || []).forEach(function (n) { pending[String(n.id)] = true; });
            var cancel = [];
            Object.keys(pending).forEach(function (id) {
                if (!want[id] || sigs[id] !== want[id].sig) cancel.push({ id: parseInt(id, 10) });
            });
            var add = ids.filter(function (id) { return !pending[id] || sigs[id] !== want[id].sig; }).map(function (id) { return want[id]; });
            if (!cancel.length && !add.length) return;

            var chain = Promise.resolve(true);
            if (add.length) {
                chain = ensureNotificationPermission().then(function (ok) {
                    if (!ok) return false;
                    return ensureChannel().then(ensureExactAlarm).then(function () { return true; });
                });
            }
            return chain.then(function (ok) {
                var c = cancel.length ? LN.cancel({ notifications: cancel }) : Promise.resolve();
                return c.then(function () {
                    var ns = {};
                    ids.forEach(function (id) { if (pending[id] && sigs[id] === want[id].sig) ns[id] = want[id].sig; });
                    if (!ok) { saveSigs(ns); return; }
                    return schedule(add).then(function () {
                        add.forEach(function (a) { ns[a.id] = a.sig; });
                        saveSigs(ns);
                    });
                });
            });
        });
    }

    function sync() {
        if (busy) { again = true; return; }
        busy = true;
        run().catch(function (e) {
            try { console.error('alarms sync failed', e); } catch (x) { /* ignore */ }
        }).then(function () {
            busy = false;
            if (again) { again = false; sync(); }
        });
    }

    function syncSoon() {
        if (timer) clearTimeout(timer);
        timer = setTimeout(sync, 400);
    }

    // Notice every save of the medicine list (add, edit, delete).
    var proto = window.Storage && window.Storage.prototype;
    if (proto && !proto.__bdPatched) {
        var origSet = proto.setItem, origRemove = proto.removeItem;
        proto.setItem = function (k) {
            var r = origSet.apply(this, arguments);
            if (k === MEDS_KEY) syncSoon();
            return r;
        };
        proto.removeItem = function (k) {
            var r = origRemove.apply(this, arguments);
            if (k === MEDS_KEY) syncSoon();
            return r;
        };
        proto.__bdPatched = true;
    }

    document.addEventListener('visibilitychange', function () { if (!document.hidden) syncSoon(); });
    window.addEventListener('focus', syncSoon);

    window.__bdAlarms = {
        sync: sync,
        // Shows a test notification in 5 seconds.
        test: function () {
            return ensureNotificationPermission().then(function (ok) {
                if (!ok) return;
                return ensureChannel().then(function () {
                    return LN.schedule({ notifications: [{
                        id: 2000000001,
                        title: 'ميعاد الدواء',
                        body: 'ده تنبيه تجريبي',
                        channelId: CHANNEL,
                        sound: 'med_alarm.wav',
                        schedule: { at: new Date(Date.now() + 5000), allowWhileIdle: true }
                    }] });
                });
            });
        },
        desired: desired
    };
    syncSoon();
})();
