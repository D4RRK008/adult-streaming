// Media server (LiveKit) integration. The broadcaster uploads once; LiveKit fans the
// video out to every viewer. Without LIVEKIT_URL the app falls back to peer to peer.
const { AccessToken, RoomServiceClient, TrackSource } = require('livekit-server-sdk');

const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = process.env;
const enabled = !!url;
if (enabled && (!key || !secret)) throw new Error('LIVEKIT_URL needs LIVEKIT_API_KEY and LIVEKIT_API_SECRET');
if (enabled && !/^wss?:\/\//.test(url)) throw new Error('LIVEKIT_URL must start with ws:// or wss://');

const httpUrl = enabled ? url.replace(/^ws/, 'http') : '';
// LIVEKIT_API_URL lets the app reach LiveKit over a private address.
const svc = enabled ? new RoomServiceClient(process.env.LIVEKIT_API_URL || httpUrl, key, secret) : null;

async function token(room, identity, host) {
  const t = new AccessToken(key, secret, { identity, ttl: 120 }); // only has to last until connected
  t.addGrant({
    room, roomJoin: true, canPublishData: false, canSubscribe: !host, canPublish: host,
    ...(host && { canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE] }),
    hidden: !host, // viewers are never listed to one another
  });
  return { url, token: await t.toJwt() };
}
module.exports = {
  enabled, httpUrl, token,
  open: room => svc.createRoom({ name: room, emptyTimeout: 120, departureTimeout: 30 }),
  close: room => svc.deleteRoom(room),
  kick: (room, identity) => svc.removeParticipant(room, identity),
};
