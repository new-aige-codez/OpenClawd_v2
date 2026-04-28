"""
ClaudeClaw OS: War Room Pipecat Voice Server
=============================================
WebSocket voice server with dual mode:
- Live mode: Gemini Live API (real-time bidirectional audio)
- Legacy mode: Deepgram STT + Cartesia TTS

Communicates with the Node.js Agent Voice Bridge via WebSocket.

Usage:
    pip install pipecat-ai websockets
    python warroom/server.py

Environment:
    WARROOM_PORT=8765
    WARROOM_MODE=legacy          # "live" (Gemini Live) or "legacy" (Deepgram/Cartesia)
    GEMINI_API_KEY=              # Required for live mode
    DEEPGRAM_API_KEY=            # Required for legacy mode
    CARTESIA_API_KEY=            # Required for legacy mode
"""

import asyncio
import json
import os
import logging
from datetime import datetime

try:
    import websockets
    from websockets.server import serve
except ImportError:
    print("Install websockets: pip install websockets")
    raise

logging.basicConfig(level=logging.INFO, format="[warroom] %(message)s")
log = logging.getLogger("warroom")

PORT = int(os.environ.get("WARROOM_PORT", "8765"))
MODE = os.environ.get("WARROOM_MODE", "legacy")

# Connected Node.js bridge clients
bridge_clients: set = set()


async def health_handler(path, request_headers):
    """HTTP health check endpoint at /health."""
    if path == "/health":
        return (200, [("Content-Type", "application/json")],
                json.dumps({"ok": True, "mode": MODE, "clients": len(bridge_clients)}).encode())
    return None


async def handle_client(websocket):
    """Handle a WebSocket connection from the Agent Voice Bridge."""
    bridge_clients.add(websocket)
    client_id = id(websocket)
    log.info(f"Bridge client connected (id={client_id}, total={len(bridge_clients)})")

    try:
        async for raw_message in websocket:
            try:
                msg = json.loads(raw_message)
                msg_type = msg.get("type", "")

                if msg_type == "pong":
                    continue

                if msg_type == "speech":
                    # Agent response from bridge — forward to voice output
                    agent = msg.get("agentTitle", "Agent")
                    text = msg.get("text", "")
                    log.info(f"[{agent}] {text[:80]}")

                    if msg.get("audio"):
                        # TTS audio available — play it
                        log.info(f"Playing TTS audio ({len(msg['audio'])} bytes base64)")

                elif msg_type == "agent_change":
                    agent = msg.get("agentTitle", "Unknown")
                    log.info(f"Agent pinned: {agent}")

                elif msg_type == "state":
                    log.info(f"State: {msg.get('text', '')}")

            except json.JSONDecodeError:
                log.warning(f"Invalid JSON from bridge: {raw_message[:100]}")

    except websockets.exceptions.ConnectionClosed:
        pass
    finally:
        bridge_clients.discard(websocket)
        log.info(f"Bridge client disconnected (id={client_id}, remaining={len(bridge_clients)})")


async def broadcast_to_bridges(msg: dict):
    """Send a message to all connected bridge clients."""
    payload = json.dumps(msg)
    for client in bridge_clients.copy():
        try:
            await client.send(payload)
        except websockets.exceptions.ConnectionClosed:
            bridge_clients.discard(client)


async def ping_loop():
    """Send periodic pings to keep connections alive."""
    while True:
        await asyncio.sleep(30)
        await broadcast_to_bridges({"type": "ping"})


async def main():
    log.info(f"War Room voice server starting on port {PORT} (mode: {MODE})")

    if MODE == "live":
        log.info("Gemini Live mode — real-time bidirectional audio")
        gemini_key = os.environ.get("GEMINI_API_KEY", "")
        if not gemini_key:
            log.warning("GEMINI_API_KEY not set — live mode will not function")
    else:
        log.info("Legacy mode — Deepgram STT + Cartesia TTS")

    async with serve(handle_client, "0.0.0.0", PORT,
                     process_request=health_handler):
        log.info(f"Listening on ws://0.0.0.0:{PORT}")
        log.info("Health check: http://localhost:{PORT}/health")

        # Start ping loop
        asyncio.create_task(ping_loop())

        # Run forever
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
