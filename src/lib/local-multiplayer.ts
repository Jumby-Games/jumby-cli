import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_MAX_PLAYERS = 4;
const MAX_ROOM_PLAYERS = 16;

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type MultiplayerState = Record<string, JsonValue>;

export interface LocalMultiplayerPlayerInfo {
  id: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface LocalMultiplayerPlayer extends LocalMultiplayerPlayerInfo {
  isHost: boolean;
  state: MultiplayerState;
}

export interface LocalMultiplayerRoomTicket {
  roomId: string;
  code: string;
  wsUrl: string;
  token: string;
  shareUrl: string;
  playerId: string;
}

export interface LocalMultiplayerRoomListing {
  id: string;
  code: string;
  playerCount: number;
  maxPlayers: number;
  metadata: MultiplayerState;
}

interface PendingToken {
  roomId: string;
  player: LocalMultiplayerPlayerInfo;
}

interface ConnectedPeer {
  player: LocalMultiplayerPlayer;
  socket: Duplex;
  sendFrame: (payload: unknown) => void;
  close: () => void;
}

interface LocalRoom {
  id: string;
  code: string;
  isPublic: boolean;
  locked: boolean;
  maxPlayers: number;
  metadata: MultiplayerState;
  state: MultiplayerState;
  hostId: string | null;
  peers: Map<string, ConnectedPeer>;
}

interface BridgeErrorBody {
  code: string;
  message: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeMaxPlayers(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_MAX_PLAYERS;
  }
  return Math.max(2, Math.min(MAX_ROOM_PLAYERS, Math.floor(value)));
}

function normalizeState(value: unknown): MultiplayerState {
  if (!isPlainObject(value)) {
    return {};
  }
  return { ...(value as MultiplayerState) };
}

function generateRoomId(): string {
  return randomBytes(32).toString("hex");
}

function generateRoomCode(): string {
  const bytes = randomBytes(6);
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return code;
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWsText(socket: Duplex, text: string): void {
  if (socket.destroyed || !socket.writable) return;
  socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
}

function sendWsPong(socket: Duplex, payload: Buffer): void {
  if (socket.destroyed || !socket.writable) return;
  socket.write(encodeWsFrame(0xA, payload));
}

function sendWsClose(socket: Duplex): void {
  if (socket.destroyed || !socket.writable) return;
  socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
  socket.end();
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  return isPlainObject(parsed) ? parsed : {};
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: unknown
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function extractPlayer(body: Record<string, unknown>): LocalMultiplayerPlayerInfo {
  const raw = isPlainObject(body.player) ? body.player : {};
  const id =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id.trim()
      : `local_${randomBytes(4).toString("hex")}`;
  const displayName =
    typeof raw.displayName === "string" && raw.displayName.trim().length > 0
      ? raw.displayName.trim()
      : `Player ${id.slice(-4)}`;
  const avatarUrl =
    typeof raw.avatarUrl === "string" && raw.avatarUrl.trim().length > 0
      ? raw.avatarUrl.trim()
      : null;
  return { id, displayName, avatarUrl };
}

export class LocalMultiplayerHub {
  private readonly rooms = new Map<string, LocalRoom>();
  private readonly roomsByCode = new Map<string, string>();
  private readonly tokens = new Map<string, PendingToken>();

  private buildTicket(
    shellOrigin: string,
    room: LocalRoom,
    player: LocalMultiplayerPlayerInfo
  ): LocalMultiplayerRoomTicket {
    const token = randomBytes(24).toString("hex");
    this.tokens.set(token, { roomId: room.id, player });

    const wsOrigin = shellOrigin.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    const shareUrl = `${shellOrigin}/?room=${encodeURIComponent(room.code)}`;
    return {
      roomId: room.id,
      code: room.code,
      wsUrl: `${wsOrigin}/__jumby/multiplayer/rooms/${room.id}/ws`,
      token,
      shareUrl,
      playerId: player.id,
    };
  }

  private createRoomRecord(params: {
    maxPlayers?: unknown;
    isPublic?: unknown;
    metadata?: unknown;
  }): LocalRoom {
    const id = generateRoomId();
    let code = generateRoomCode();
    while (this.roomsByCode.has(code)) {
      code = generateRoomCode();
    }
    const room: LocalRoom = {
      id,
      code,
      isPublic: params.isPublic === undefined ? true : Boolean(params.isPublic),
      locked: false,
      maxPlayers: normalizeMaxPlayers(params.maxPlayers),
      metadata: normalizeState(params.metadata),
      state: {},
      hostId: null,
      peers: new Map(),
    };
    this.rooms.set(id, room);
    this.roomsByCode.set(code, id);
    return room;
  }

  createRoom(
    shellOrigin: string,
    player: LocalMultiplayerPlayerInfo,
    params: Record<string, unknown> = {}
  ): LocalMultiplayerRoomTicket {
    const room = this.createRoomRecord(params);
    return this.buildTicket(shellOrigin, room, player);
  }

  joinRoom(
    shellOrigin: string,
    player: LocalMultiplayerPlayerInfo,
    codeOrRoomId: string
  ):
    | { ok: true; ticket: LocalMultiplayerRoomTicket }
    | { ok: false; error: BridgeErrorBody } {
    const trimmed = codeOrRoomId.trim();
    const byId = this.rooms.get(trimmed);
    const byCodeId = this.roomsByCode.get(trimmed.toUpperCase());
    const room = byId ?? (byCodeId ? this.rooms.get(byCodeId) : undefined);

    if (!room) {
      return {
        ok: false,
        error: {
          code: "ROOM_NOT_FOUND",
          message: `No local multiplayer room found for "${trimmed}".`,
        },
      };
    }
    if (room.locked) {
      return {
        ok: false,
        error: {
          code: "ROOM_LOCKED",
          message: `Room ${room.code} is locked.`,
        },
      };
    }
    if (room.peers.size >= room.maxPlayers && !room.peers.has(player.id)) {
      return {
        ok: false,
        error: {
          code: "ROOM_FULL",
          message: `Room ${room.code} is full (${room.maxPlayers}/${room.maxPlayers}).`,
        },
      };
    }
    return { ok: true, ticket: this.buildTicket(shellOrigin, room, player) };
  }

  quickMatch(
    shellOrigin: string,
    player: LocalMultiplayerPlayerInfo,
    params: Record<string, unknown> = {}
  ): LocalMultiplayerRoomTicket {
    const requestedMeta = normalizeState(params.metadata);
    const requestedMode =
      typeof params.mode === "string"
        ? params.mode
        : typeof requestedMeta.mode === "string"
          ? requestedMeta.mode
          : undefined;

    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.locked) continue;
      if (room.peers.size >= room.maxPlayers) continue;
      if (requestedMode !== undefined && room.metadata.mode !== requestedMode) {
        continue;
      }
      return this.buildTicket(shellOrigin, room, player);
    }

    const metadata =
      requestedMode !== undefined
        ? { ...requestedMeta, mode: requestedMode }
        : requestedMeta;
    const room = this.createRoomRecord({
      maxPlayers: params.maxPlayers,
      isPublic: true,
      metadata,
    });
    return this.buildTicket(shellOrigin, room, player);
  }

  listRooms(): LocalMultiplayerRoomListing[] {
    const listings: LocalMultiplayerRoomListing[] = [];
    for (const room of this.rooms.values()) {
      if (!room.isPublic || room.locked) continue;
      if (room.peers.size >= room.maxPlayers) continue;
      listings.push({
        id: room.id,
        code: room.code,
        playerCount: room.peers.size,
        maxPlayers: room.maxPlayers,
        metadata: { ...room.metadata },
      });
    }
    return listings;
  }

  async handleHttpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    shellOrigin: string
  ): Promise<boolean> {
    const url = new URL(req.url ?? "/", shellOrigin);
    if (!url.pathname.startsWith("/__jumby/multiplayer/")) {
      return false;
    }

    try {
      if (req.method === "GET" && url.pathname === "/__jumby/multiplayer/listRooms") {
        writeJson(res, 200, { ok: true, result: { rooms: this.listRooms() } });
        return true;
      }

      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const player = extractPlayer(body);
        const params = isPlainObject(body.params) ? body.params : {};

        if (url.pathname === "/__jumby/multiplayer/createRoom") {
          const ticket = this.createRoom(shellOrigin, player, params);
          writeJson(res, 200, { ok: true, result: ticket });
          return true;
        }

        if (url.pathname === "/__jumby/multiplayer/joinRoom") {
          const codeOrRoomId =
            typeof params.codeOrRoomId === "string" ? params.codeOrRoomId : "";
          const joined = this.joinRoom(shellOrigin, player, codeOrRoomId);
          if (!joined.ok) {
            writeJson(res, 200, { ok: false, error: joined.error });
            return true;
          }
          writeJson(res, 200, { ok: true, result: joined.ticket });
          return true;
        }

        if (url.pathname === "/__jumby/multiplayer/quickMatch") {
          const ticket = this.quickMatch(shellOrigin, player, params);
          writeJson(res, 200, { ok: true, result: ticket });
          return true;
        }
      }

      writeJson(res, 404, {
        ok: false,
        error: { code: "NOT_FOUND", message: "Unknown local multiplayer endpoint." },
      });
      return true;
    } catch (err) {
      writeJson(res, 400, {
        ok: false,
        error: {
          code: "INVALID_PARAMS",
          message: err instanceof Error ? err.message : "Invalid multiplayer request.",
        },
      });
      return true;
    }
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const match = url.pathname.match(
      /^\/__jumby\/multiplayer\/rooms\/([a-f0-9]{64})\/ws$/
    );
    if (!match) {
      return false;
    }

    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || key.length === 0) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return true;
    }

    const accept = createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n")
    );

    const roomId = match[1]!;
    const token = url.searchParams.get("token") ?? "";
    const pending = this.tokens.get(token);
    const room = this.rooms.get(roomId);

    if (!pending || pending.roomId !== roomId || !room) {
      sendWsText(
        socket,
        JSON.stringify({
          type: "error",
          code: "ROOM_NOT_FOUND",
          message: "Invalid or expired local multiplayer room token.",
        })
      );
      sendWsClose(socket);
      return true;
    }

    this.attachPeer(room, pending.player, socket, head);
    return true;
  }

  private snapshotPlayers(room: LocalRoom): LocalMultiplayerPlayer[] {
    return Array.from(room.peers.values()).map((peer) => ({
      id: peer.player.id,
      displayName: peer.player.displayName,
      avatarUrl: peer.player.avatarUrl,
      isHost: peer.player.id === room.hostId,
      state: { ...peer.player.state },
    }));
  }

  private broadcast(
    room: LocalRoom,
    frame: unknown,
    excludePlayerId?: string
  ): void {
    for (const [id, peer] of room.peers.entries()) {
      if (excludePlayerId && id === excludePlayerId) continue;
      peer.sendFrame(frame);
    }
  }

  private attachPeer(
    room: LocalRoom,
    playerInfo: LocalMultiplayerPlayerInfo,
    socket: Duplex,
    head: Buffer
  ): void {
    const existing = room.peers.get(playerInfo.id);
    if (existing) {
      existing.close();
      room.peers.delete(playerInfo.id);
    }

    if (room.peers.size >= room.maxPlayers) {
      sendWsText(
        socket,
        JSON.stringify({
          type: "error",
          code: "ROOM_FULL",
          message: `Room ${room.code} is full.`,
        })
      );
      sendWsClose(socket);
      return;
    }

    if (!room.hostId || !room.peers.has(room.hostId)) {
      room.hostId = playerInfo.id;
    }

    const player: LocalMultiplayerPlayer = {
      id: playerInfo.id,
      displayName: playerInfo.displayName,
      avatarUrl: playerInfo.avatarUrl,
      isHost: room.hostId === playerInfo.id,
      state: {},
    };

    const peer: ConnectedPeer = {
      player,
      socket,
      sendFrame: (frame) => sendWsText(socket, JSON.stringify(frame)),
      close: () => sendWsClose(socket),
    };

    room.peers.set(player.id, peer);

    const players = this.snapshotPlayers(room);
    peer.sendFrame({
      type: "welcome",
      roomId: room.id,
      code: room.code,
      selfId: player.id,
      hostId: room.hostId,
      players,
      state: { ...room.state },
    });

    this.broadcast(
      room,
      { type: "players_changed", players },
      player.id
    );

    let buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

    const processFrames = (): void => {
      while (buffer.length >= 2) {
        const first = buffer[0]!;
        const second = buffer[1]!;
        const opcode = first & 0x0f;
        const masked = (second & 0x80) !== 0;
        let payloadLen = second & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;

        let payload = buffer.subarray(
          offset + maskLen,
          offset + maskLen + payloadLen
        );
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4);
          const unmasked = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i += 1) {
            unmasked[i] = payload[i]! ^ mask[i % 4]!;
          }
          payload = unmasked;
        }

        buffer = buffer.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          sendWsClose(socket);
          return;
        }
        if (opcode === 0x9) {
          sendWsPong(socket, payload);
          continue;
        }
        if (opcode === 0x1) {
          this.handleClientMessage(room, peer, payload.toString("utf8"));
        }
      }
    };

    let cleanedUp = false;
    const cleanup = (): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (room.peers.get(player.id) !== peer) return;
      room.peers.delete(player.id);

      if (room.peers.size === 0) {
        this.rooms.delete(room.id);
        this.roomsByCode.delete(room.code);
        return;
      }

      if (room.hostId === player.id) {
        const nextHost = room.peers.values().next().value as
          | ConnectedPeer
          | undefined;
        room.hostId = nextHost?.player.id ?? null;
        if (room.hostId) {
          this.broadcast(room, { type: "host_changed", hostId: room.hostId });
        }
      }

      this.broadcast(room, {
        type: "players_changed",
        players: this.snapshotPlayers(room),
      });
    };

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      processFrames();
    });
    socket.on("close", cleanup);
    socket.on("end", cleanup);
    socket.on("error", cleanup);

    if (buffer.length > 0) {
      processFrames();
    }
  }

  private handleClientMessage(
    room: LocalRoom,
    peer: ConnectedPeer,
    raw: string
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isPlainObject(parsed) || typeof parsed.type !== "string") {
      return;
    }

    switch (parsed.type) {
      case "ping": {
        peer.sendFrame({ type: "pong" });
        return;
      }
      case "send": {
        if (typeof parsed.event !== "string" || parsed.event.length === 0) {
          return;
        }
        const messageFrame = {
          type: "message",
          event: parsed.event,
          payload: (parsed.payload ?? null) as JsonValue,
          fromId: peer.player.id,
        };
        if (typeof parsed.targetId === "string" && parsed.targetId.length > 0) {
          room.peers.get(parsed.targetId)?.sendFrame(messageFrame);
        } else {
          this.broadcast(room, messageFrame, peer.player.id);
        }
        return;
      }
      case "set_state": {
        const patch = normalizeState(parsed.patch);
        Object.assign(room.state, patch);
        this.broadcast(room, {
          type: "state_changed",
          state: { ...room.state },
          patch,
        });
        return;
      }
      case "set_player_state": {
        const patch = normalizeState(parsed.patch);
        Object.assign(peer.player.state, patch);
        this.broadcast(room, {
          type: "players_changed",
          players: this.snapshotPlayers(room),
        });
        return;
      }
      case "lock": {
        if (room.hostId !== peer.player.id) {
          peer.sendFrame({
            type: "error",
            code: "NOT_HOST",
            message: "Only the room host can lock the room.",
          });
          return;
        }
        room.locked = true;
        return;
      }
    }
  }

  close(): void {
    for (const room of this.rooms.values()) {
      for (const peer of room.peers.values()) {
        peer.socket.destroy();
      }
    }
    this.rooms.clear();
    this.roomsByCode.clear();
    this.tokens.clear();
  }
}
