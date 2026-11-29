// Medication alarms for the Android app (Capacitor wrapper).
// Reads the medicine list the web app saves in localStorage ("bd-meds-v1") and hands it to the
// native app, which keeps one repeating daily alarm per medicine and time (AlarmManager alarm
// clock, works when the app is closed or offline). In a normal browser or PWA this file does
// nothing, so the website keeps working as before.
(function () {
    'use strict';
    if (window.__bdAlarms) return;
    var Cap = window.Capacitor;
    if (!Cap || typeof Cap.isNativePlatform !== 'function' || !Cap.isNativePlatform()) return;

    // The page does not bundle @capacitor/core, so talk to the native bridge directly.
    function nativePlugin(name) {
        var headers = Cap.PluginHeaders || [];
        var found = false;
        for (var i = 0; i < headers.length; i += 1) { if (headers[i].name === name) found = true; }
        if (!found || typeof Cap.nativePromise !== 'function') return null;
        return new Proxy({}, { get: function (_t, method) {
            return function (opts) { return Cap.nativePromise(name, String(method), opts || {}); };
        } });
    }
    var LN = nativePlugin('LocalNotifications'); // used only for the Android 13+ permission prompt
    var HN = nativePlugin('HealthNative');
    if (!HN) return;

    var MEDS_KEY = 'bd-meds-v1';
    var SIG_KEY = 'bd-alarm-sig-v2';
    var ASKED_KEY = 'bd-alarm-asked-v1';
    var BATT_KEY = 'bd-alarm-batt-asked-v1';
    var MIGR_KEY = 'bd-alarm-legacy-cleared-v1';

    var busy = false, again = false, timer = null, lastError = '';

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

    function fmt12(h, m) {
        var p = h >= 12 ? 'م' : 'ص';
        var hh = h % 12; if (hh === 0) hh = 12;
        return hh + ':' + ('0' + m).slice(-2) + ' ' + p;
    }

    // One alarm per medicine and time. The id is stable for the same medicine and time.
    function desired() {
        var out = [];
        readMeds().forEach(function (m) {
            if (!m || !m.id || !m.name || !Array.isArray(m.times)) return;
            m.times.forEach(function (t) {
                var match = /^([01]?[0-9]|2[0-3]):([0-5][0-9])$/.exec(String(t));
                if (!match) return;
                var h = parseInt(match[1], 10), mi = parseInt(match[2], 10);
                var dose = m.dose ? ' (' + m.dose + ')' : '';
                out.push({
                    id: hash31(m.id + '|' + h + ':' + mi),
                    title: 'ميعاد الدواء',
                    body: 'خد ' + m.name + dose + ' - الساعة ' + fmt12(h, mi),
                    hour: h,
                    minute: mi
                });
            });
        });
        return out;
    }

    // ---- Arabic dialogs ----
    function overlay(build) {
        var wrap = document.createElement('div');
        wrap.setAttribute('dir', 'rtl');
        wrap.style.cssText = 'position:fixed;left:0;right:0;top:0;bottom:0;z-index:2147483647;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:20px;font-family:inherit';
        var box = document.createElement('div');
        box.style.cssText = 'background:#fff;color:#222;border-radius:16px;max-width:440px;width:100%;max-height:90vh;overflow:auto;padding:20px;line-height:1.7;box-shadow:0 8px 32px rgba(0,0,0,.35)';
        wrap.appendChild(box);
        function close() { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }
        build(box, close);
        (document.body || document.documentElement).appendChild(wrap);
    }
    function el(tag, css, text) {
        var e = document.createElement(tag);
        if (css) e.style.cssText = css;
        if (text != null) e.textContent = text;
        return e;
    }
    function btn(label, primary, onclick) {
        var b = el('button', (primary ? 'background:#b3172a;color:#fff;' : 'background:#eee;color:#333;') + 'border:0;border-radius:10px;padding:11px 16px;font-size:15px;font-weight:700;margin:4px 0 0 8px', label);
        b.type = 'button';
        b.onclick = onclick;
        return b;
    }
    function ask(title, text, okLabel, cancelLabel) {
        return new Promise(function (resolve) {
            overlay(function (box, close) {
                box.appendChild(el('div', 'font-weight:700;font-size:18px;margin-bottom:8px;color:#b3172a', title));
                box.appendChild(el('div', 'font-size:16px;margin-bottom:14px', text));
                box.appendChild(btn(okLabel, true, function () { close(); resolve(true); }));
                box.appendChild(btn(cancelLabel, false, function () { close(); resolve(false); }));
            });
        });
    }

    // Notification permission (Android 13+), with an Arabic explanation first.
    function ensureNotificationPermission() {
        if (!LN) return Promise.resolve(true);
        return LN.checkPermissions().then(function (st) {
            if (st.display === 'granted') return true;
            var asked = false;
            try { asked = window.localStorage.getItem(ASKED_KEY) === '1'; } catch (e) { /* ignore */ }
            if (st.display === 'denied' && asked) {
                return ask('التنبيهات مقفولة',
                    'علشان التطبيق ينبهك بمواعيد الدواء لازم تسمح بالإشعارات. افتح إعدادات الإشعارات واختار "السماح".',
                    'افتح الإعدادات', 'مش دلوقتي').then(function (go) {
                    if (go) HN.openNotificationSettings();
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
        }).catch(function () { return true; });
    }

    var BATTERY_HELP = 'في موبايلات سامسونج: الإعدادات > التطبيقات > تطبيق الصحة > البطارية > اختار "غير مقيّد" (Unrestricted)، وبعدين الإعدادات > البطارية > حدود الاستخدام في الخلفية، وشيل التطبيق من "التطبيقات النائمة" و"التطبيقات الخاملة".';

    function ensureBattery() {
        return HN.getStatus().then(function (st) {
            if (st.batteryUnrestricted) return;
            var asked = false;
            try { asked = window.localStorage.getItem(BATT_KEY) === '1'; } catch (e) { /* ignore */ }
            if (asked) return;
            try { window.localStorage.setItem(BATT_KEY, '1'); } catch (e) { /* ignore */ }
            return ask('خلي التنبيه يرن في ميعاده',
                'بعض الموبايلات (خصوصا سامسونج) بتنيّم التطبيقات وتأخر التنبيه. اسمح للتطبيق يشتغل في الخلفية من غير قيود.',
                'السماح', 'مش دلوقتي').then(function (go) {
                if (go) HN.requestIgnoreBattery();
            });
        }).catch(function () { /* ignore */ });
    }

    // ---- sync ----
    function clearLegacy() {
        // v1.1.0 used the notification plugin's own schedule. Remove any alarms it left behind.
        var done = false;
        try { done = window.localStorage.getItem(MIGR_KEY) === '1'; } catch (e) { /* ignore */ }
        if (done || !LN) return Promise.resolve();
        return LN.getPending().then(function (res) {
            var list = ((res && res.notifications) || []).map(function (n) { return { id: parseInt(n.id, 10) }; });
            return list.length ? LN.cancel({ notifications: list }) : null;
        }).then(function () {
            try { window.localStorage.setItem(MIGR_KEY, '1'); } catch (e) { /* ignore */ }
        }).catch(function () { /* ignore */ });
    }

    var prompting = false;
    // Permission and battery dialogs run outside the sync lock so a dialog never delays saving alarms.
    var lastPromptSig = '';
    function prompts(want) {
        var sig = String(hash31(JSON.stringify(want)));
        if (prompting || !want.length || sig === lastPromptSig) return;
        lastPromptSig = sig;
        prompting = true;
        ensureNotificationPermission().then(function (ok) { if (ok) return ensureBattery(); })
            .catch(function () { /* ignore */ })
            .then(function () { prompting = false; refreshPill(); });
    }

    function run() {
        var want = desired();
        var sig = String(hash31(JSON.stringify(want)));
        return clearLegacy().then(function () {
            return HN.setAlarms({ alarms: want });
        }).then(function () {
            lastError = '';
            try { window.localStorage.setItem(SIG_KEY, sig); } catch (e) { /* ignore */ }
            return want;
        });
    }

    function sync() {
        if (busy) { again = true; return; }
        busy = true;
        run().then(function (want) { prompts(want); }).catch(function (e) {
            lastError = String((e && (e.message || e)) || e);
            try { console.error('alarms sync failed', e); } catch (x) { /* ignore */ }
        }).then(function () {
            busy = false;
            refreshPill();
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

    // ---- status pill and sheet (only on the medications page) ----
    var pill = null, pillTimer = null;
    function onMedsPage() { return /^#\/meds/.test(window.location.hash || ''); }

    function whenText(ms) {
        var d = new Date(ms), now = new Date();
        var day = d.toDateString() === now.toDateString() ? 'النهاردة' : 'بكرة';
        return day + ' ' + fmt12(d.getHours(), d.getMinutes());
    }

    function refreshPill() {
        if (!document.body) return;
        if (!onMedsPage()) { if (pill && pill.parentNode) pill.parentNode.removeChild(pill); pill = null; return; }
        HN.getStatus().then(function (st) {
            var warn = !st.notificationsEnabled || !st.channelEnabled || !!lastError;
            var text;
            if (!st.count) text = '🔔 مفيش تنبيهات مفعّلة';
            else text = '🔔 ' + st.count + ' تنبيه شغال · الجاي ' + whenText(st.nextAt);
            if (warn) text = '⚠️ ' + text;
            if (!pill) {
                pill = el('button', 'position:fixed;left:12px;bottom:12px;z-index:2147483000;border:0;border-radius:22px;padding:10px 14px;font-size:14px;font-weight:700;box-shadow:0 2px 10px rgba(0,0,0,.3);font-family:inherit');
                pill.type = 'button';
                pill.setAttribute('dir', 'rtl');
                pill.onclick = openSheet;
                document.body.appendChild(pill);
            }
            pill.style.background = warn ? '#fff3cd' : '#e7f6ec';
            pill.style.color = warn ? '#7a5b00' : '#14532d';
            pill.textContent = text;
        }).catch(function () { /* ignore */ });
    }

    function row(label, value, ok) {
        var r = el('div', 'display:flex;justify-content:space-between;gap:10px;padding:6px 0;border-bottom:1px solid #eee;font-size:15px');
        r.appendChild(el('span', '', label));
        r.appendChild(el('span', 'font-weight:700;color:' + (ok ? '#14532d' : '#b3172a'), value));
        return r;
    }

    function openSheet() {
        HN.getStatus().then(function (st) {
            overlay(function (box, close) {
                box.appendChild(el('div', 'font-weight:700;font-size:18px;margin-bottom:8px;color:#b3172a', 'حالة تنبيهات الأدوية'));
                box.appendChild(row('تنبيهات مفعّلة', String(st.count), st.count > 0));
                box.appendChild(row('التنبيه الجاي', st.count ? whenText(st.nextAt) : '-', st.count > 0));
                box.appendChild(row('إذن الإشعارات', st.notificationsEnabled ? 'شغال' : 'مقفول', st.notificationsEnabled));
                box.appendChild(row('قناة الصوت', st.channelEnabled ? 'شغالة' : 'مقفولة', st.channelEnabled));
                box.appendChild(row('البطارية في الخلفية', st.batteryUnrestricted ? 'غير مقيّد' : 'ممكن تتأخر', st.batteryUnrestricted));
                box.appendChild(row('آخر تنبيه رن', st.lastAt ? (new Date(st.lastAt).toLocaleString('ar-EG') + ' (' + st.lastResult + ')') : 'لسه ولا مرة', !!st.lastAt));
                if (lastError) box.appendChild(row('خطأ', lastError, false));
                box.appendChild(el('div', 'font-size:13px;color:#555;margin:10px 0', BATTERY_HELP));
                var actions = el('div', 'margin-top:6px');
                actions.appendChild(btn('جرّب تنبيه بعد 10 ثواني', true, function () {
                    ensureNotificationPermission().then(function (ok) {
                        if (!ok) return;
                        return HN.test({ seconds: 10 }).then(function () { close(); });
                    });
                }));
                if (!st.notificationsEnabled || !st.channelEnabled) actions.appendChild(btn('إعدادات الإشعارات', false, function () { HN.openNotificationSettings(); }));
                if (!st.batteryUnrestricted) actions.appendChild(btn('السماح بالخلفية', false, function () { HN.requestIgnoreBattery(); }));
                actions.appendChild(btn('إعدادات التطبيق', false, function () { HN.openAppSettings(); }));
                actions.appendChild(btn('إغلاق', false, close));
                box.appendChild(actions);
            });
        });
    }

    window.addEventListener('hashchange', function () { refreshPill(); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { syncSoon(); refreshPill(); } });
    window.addEventListener('focus', function () { syncSoon(); refreshPill(); });
    pillTimer = setInterval(function () { if (!document.hidden) refreshPill(); }, 20000);

    window.__bdAlarms = {
        sync: sync,
        test: function () { return HN.test({ seconds: 10 }); },
        status: function () { return HN.getStatus(); },
        desired: desired,
        fmt12: fmt12
    };
    syncSoon();
})();
