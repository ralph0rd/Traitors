(function() {
    'use strict';

    // Keys that get synced across devices via WebSocket
    var SYNCED_KEYS = [
        'traitorsGameState', 'game3State', 'game4State', 'game5State',
        'roundTableState', 'playerVotes', 'playerStatusBoard'
    ];
    var syncSet = {};
    for (var i = 0; i < SYNCED_KEYS.length; i++) {
        syncSet[SYNCED_KEYS[i]] = true;
    }

    // Save original localStorage methods
    var _setItem = localStorage.setItem.bind(localStorage);
    var _getItem = localStorage.getItem.bind(localStorage);
    var _removeItem = localStorage.removeItem.bind(localStorage);

    var ws = null;
    var connected = false;
    var receivingUpdate = false;
    var reconnectDelay = 1000;

    function connect() {
        // Auto-detect server URL from the page's host
        if (!location.host) return; // file:// protocol, no server
        var protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        var url = protocol + '//' + location.host;
        console.log('[Sync] Connecting to ' + url);
        ws = new WebSocket(url);

        ws.onopen = function() {
            connected = true;
            reconnectDelay = 1000;
            console.log('[Sync] Connected to server');
        };

        ws.onmessage = function(event) {
            var msg;
            try {
                msg = JSON.parse(event.data);
            } catch (e) {
                console.error('[Sync] Failed to parse message:', e);
                return;
            }

            if (msg.type === 'init') {
                console.log('[Sync] Received init with keys:', Object.keys(msg.states));
                receivingUpdate = true;
                var keys = Object.keys(msg.states);
                for (var i = 0; i < keys.length; i++) {
                    var key = keys[i];
                    if (syncSet[key]) {
                        try {
                            _setItem(key, msg.states[key]);
                        } catch(e) {
                            console.warn('[Sync] localStorage write failed for', key, ':', e.message);
                        }
                    }
                }
                receivingUpdate = false;
                // Dispatch a custom event so pages know sync data arrived
                window.dispatchEvent(new Event('syncReady'));
            }

            if (msg.type === 'update') {
                console.log('[Sync] Received update for:', msg.key, '(' + (msg.value ? msg.value.length : 0) + ' chars)');
                receivingUpdate = true;
                try {
                    _setItem(msg.key, msg.value);
                } catch(e) {
                    console.warn('[Sync] localStorage write failed:', e.message);
                }
                receivingUpdate = false;
                // Fire storage event manually so same-page listeners work
                try {
                    window.dispatchEvent(new StorageEvent('storage', {
                        key: msg.key,
                        newValue: msg.value
                    }));
                } catch(e) {}
            }

            if (msg.type === 'remove') {
                receivingUpdate = true;
                try {
                    _removeItem(msg.key);
                } catch(e) {}
                receivingUpdate = false;
            }
        };

        ws.onclose = function() {
            connected = false;
            console.log('[Sync] Disconnected. Reconnecting in ' + reconnectDelay + 'ms...');
            setTimeout(connect, reconnectDelay);
            // Back off slightly on repeated disconnects
            reconnectDelay = Math.min(reconnectDelay * 1.5, 10000);
        };

        ws.onerror = function(err) {
            console.error('[Sync] WebSocket error:', err);
            ws.close();
        };
    }

    // Monkey-patch localStorage.setItem
    localStorage.setItem = function(key, value) {
        try {
            _setItem(key, value);
        } catch(e) {
            console.warn('[Sync] localStorage.setItem failed:', e.message);
        }
        if (syncSet[key] && !receivingUpdate && connected && ws && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify({ type: 'set', key: key, value: value }));
            } catch(e) {
                console.warn('[Sync] WebSocket send failed:', e.message);
            }
        }
    };

    // Monkey-patch localStorage.removeItem
    localStorage.removeItem = function(key) {
        try {
            _removeItem(key);
        } catch(e) {}
        if (syncSet[key] && !receivingUpdate && connected && ws && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify({ type: 'remove', key: key }));
            } catch(e) {}
        }
    };

    // Start connection
    connect();
})();
