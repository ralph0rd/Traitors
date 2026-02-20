const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = 3000;
const ROOT = path.resolve(__dirname);

const SYNCED_KEYS = new Set([
    'traitorsGameState', 'game3State', 'game4State', 'game5State',
    'roundTableState', 'playerVotes', 'playerStatusBoard'
]);

const MIME_TYPES = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
};

// In-memory state store
const stateStore = new Map();

// Find all HTML files recursively
function findHtmlFiles(dir, base) {
    let results = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        const relPath = path.join(base, entry.name);
        if (entry.isDirectory() && entry.name !== 'node_modules') {
            results = results.concat(findHtmlFiles(fullPath, relPath));
        } else if (entry.isFile() && entry.name.endsWith('.html')) {
            results.push(relPath);
        }
    }
    return results;
}

// Generate index page
function serveIndex(res) {
    const files = findHtmlFiles(ROOT, '');
    // Group by directory
    const groups = {};
    for (const file of files) {
        const dir = path.dirname(file) || '.';
        if (!groups[dir]) groups[dir] = [];
        groups[dir].push(file);
    }

    let html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>The Traitors - Game Server</title>
<style>
  body { font-family: -apple-system, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; background: #1a1a2e; color: #e0e0e0; }
  h1 { color: #c4a35a; border-bottom: 2px solid #c4a35a; padding-bottom: 10px; }
  h2 { color: #8b7355; margin-top: 30px; }
  a { color: #6db3f2; text-decoration: none; display: block; padding: 8px 12px; margin: 2px 0; border-radius: 4px; }
  a:hover { background: #2a2a4e; }
  .status { margin-top: 30px; padding: 15px; background: #2a2a4e; border-radius: 8px; font-size: 14px; color: #888; }
  .status span { color: #4caf50; font-weight: bold; }
</style></head><body>
<h1>THE TRAITORS - Game Server</h1>`;

    const sortedDirs = Object.keys(groups).sort();
    for (const dir of sortedDirs) {
        const label = dir === '.' ? 'Root' : dir;
        html += `<h2>${label}</h2>`;
        for (const file of groups[dir].sort()) {
            const href = '/' + file.split(path.sep).map(encodeURIComponent).join('/');
            const name = path.basename(file);
            html += `<a href="${href}">${name}</a>`;
        }
    }

    html += `<div class="status">Server status: <span>Running</span><br>
WebSocket: <span>Active</span><br>
Connected clients: <span id="cc">0</span></div>
</body></html>`;

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
}

// HTTP server
const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split('?')[0]);

    if (urlPath === '/' || urlPath === '') {
        return serveIndex(res);
    }

    if (urlPath === '/sync.js') {
        const syncPath = path.join(ROOT, 'sync.js');
        fs.readFile(syncPath, (err, data) => {
            if (err) {
                res.writeHead(404);
                return res.end('Not found');
            }
            res.writeHead(200, { 'Content-Type': 'application/javascript' });
            res.end(data);
        });
        return;
    }

    // Serve static files
    const filePath = path.resolve(path.join(ROOT, urlPath));

    // Security: ensure path is within ROOT
    if (!filePath.startsWith(ROOT)) {
        res.writeHead(403);
        return res.end('Forbidden');
    }

    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404);
            return res.end('Not found');
        }
        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
    });
});

// WebSocket server - 50MB max to handle large drawing data
const wss = new WebSocketServer({ server, maxPayload: 50 * 1024 * 1024 });

// Prevent server crashes from unhandled errors
process.on('uncaughtException', (err) => {
    console.error('[Server] Uncaught exception:', err.message);
});
process.on('unhandledRejection', (err) => {
    console.error('[Server] Unhandled rejection:', err);
});

wss.on('connection', (ws) => {
    // Send current state snapshot to new client
    const states = {};
    for (const [key, value] of stateStore) {
        states[key] = value;
    }
    const initPayload = JSON.stringify({ type: 'init', states });
    console.log(`Client connected (${wss.clients.size} total) - sending init: ${(initPayload.length / 1024).toFixed(1)}KB`);
    try {
        ws.send(initPayload);
    } catch(e) {
        console.error('[Server] Error sending init:', e.message);
    }

    ws.on('message', (data) => {
        let msg;
        try {
            msg = JSON.parse(data);
        } catch (e) {
            return;
        }

        if (msg.type === 'set' && SYNCED_KEYS.has(msg.key)) {
            const valLen = typeof msg.value === 'string' ? msg.value.length : 0;
            console.log(`[Sync] SET ${msg.key} (${(valLen/1024).toFixed(1)}KB) -> broadcasting to ${wss.clients.size - 1} clients`);
            stateStore.set(msg.key, msg.value);
            broadcast(ws, { type: 'update', key: msg.key, value: msg.value });
        }

        if (msg.type === 'remove' && SYNCED_KEYS.has(msg.key)) {
            stateStore.delete(msg.key);
            broadcast(ws, { type: 'remove', key: msg.key });
        }
    });

    ws.on('error', (err) => {
        console.error('[Server] WebSocket client error:', err.message);
    });

    ws.on('close', () => {
        console.log(`Client disconnected (${wss.clients.size} total)`);
    });

    // Ping/pong health
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
});

// Health check interval
setInterval(() => {
    wss.clients.forEach((ws) => {
        if (!ws.isAlive) return ws.terminate();
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

function broadcast(sender, msg) {
    const data = JSON.stringify(msg);
    wss.clients.forEach((client) => {
        if (client !== sender && client.readyState === 1) {
            try {
                client.send(data);
            } catch(e) {
                console.error('[Server] Broadcast error:', e.message);
            }
        }
    });
}

// Get local IP addresses
function getLocalIPs() {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                ips.push(iface.address);
            }
        }
    }
    return ips;
}

server.listen(PORT, '0.0.0.0', () => {
    console.log('\n========================================');
    console.log('  THE TRAITORS - Game Server');
    console.log('========================================\n');
    console.log(`  Local:    http://localhost:${PORT}/`);
    const ips = getLocalIPs();
    for (const ip of ips) {
        console.log(`  Network:  http://${ip}:${PORT}/`);
    }
    console.log('\n  Open the Network URL on other devices');
    console.log('  (phones, tablets, TVs) on the same WiFi.\n');
    console.log('========================================\n');
});
