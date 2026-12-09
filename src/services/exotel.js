import { normalizePhone } from './ai/registration.js';

const API_HOSTS = ['api.exotel.com', 'api.in.exotel.com'];
export const MAX_RECORDING_BYTES = 25 * 1024 * 1024;

export function exotelConfigured(config) {
  return Boolean(config?.accountSid && config.apiKey && config.apiToken && config.callerId &&
    API_HOSTS.includes(config.host) && config.recordingHosts?.length);
}

export function callNumbers(from, to) {
  const agent = normalizePhone(from), parent = normalizePhone(to);
  if (!agent || !parent || agent === parent) throw new Error('Enter distinct, valid Indian mobile numbers');
  return { agent, parent };
}

export function secureRecordingUrl(raw, hosts) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
    !hosts.includes(url.hostname)) throw new Error('Recording host is not allowed');
  return url;
}

export function callOutcome(call) {
  const state = String(call?.Status || '').toLowerCase();
  if (['failed','busy','no-answer','canceled','cancelled'].includes(state)) return 'failed';
  if (state === 'completed') return call.RecordingUrl ? 'ready' : 'awaiting-recording';
  return ['queued','in-progress'].includes(state) ? state : 'queued';
}

export function createExotel(config, request = fetch) {
  if (!exotelConfigured(config)) throw new Error('Phone calling is not configured');
  const base = 'https://' + config.host + '/v1/Accounts/' + encodeURIComponent(config.accountSid);
  const auth = 'Basic ' + Buffer.from(config.apiKey + ':' + config.apiToken).toString('base64');
  async function api(path, options = {}) {
    const response = await request(base + path, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Authorization: auth, ...options.headers },
    });
    if (!response.ok) { const error = new Error('Exotel request failed (' + response.status + ')'); error.rejected = [400,401,403,404,422,429].includes(response.status); throw error; }
    const data = await response.json();
    if (!data.Call?.Sid) throw new Error('Invalid Exotel response');
    return data.Call;
  }
  return {
    async start(from, to, sessionId) {
      const {agent,parent} = callNumbers(from,to);
      return api('/Calls/connect', {
        method: 'POST', headers: {'Content-Type':'application/x-www-form-urlencoded'},
        body: new URLSearchParams({From:agent, To:parent, CallerId:config.callerId,
          Record:'true', RecordingFormat:'mp3', TimeLimit:'3600', TimeOut:'45', CustomField:sessionId}),
      });
    },
    async details(sid) {
      const call = await api('/Calls/' + encodeURIComponent(sid) + '.json?details=true');
      if (call.Sid !== sid) throw new Error('Call ID mismatch');
      return call;
    },
    async recording(raw) {
      const url = secureRecordingUrl(raw,config.recordingHosts);
      // No API credentials are sent to the recording storage host.
      const response = await request(url, {redirect:'error',signal:AbortSignal.timeout(60000)});
      if (!response.ok || !response.body) throw new Error('Recording is not available yet');
      if (Number(response.headers.get('content-length') || 0) > MAX_RECORDING_BYTES) throw new Error('Recording exceeds upload limit');
      const reader = response.body.getReader(), chunks = [];
      let size = 0;
      try {
        while (true) {
          const {done,value} = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_RECORDING_BYTES) throw new Error('Recording exceeds upload limit');
          chunks.push(Buffer.from(value));
        }
      } finally { await reader.cancel().catch(()=>{}); }
      const bytes = Buffer.concat(chunks);
      const wave = bytes.length > 44 && bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WAVE';
      const mp3 = bytes.length > 10 && (bytes.toString('ascii',0,3)==='ID3' || (bytes[0]===255 && (bytes[1]&224)===224));
      if (!wave && !mp3) throw new Error('Provider did not return a supported audio recording');
      return {bytes,extension:wave?'wav':'mp3',mimeType:wave?'audio/wav':'audio/mpeg'};
    }
  };
}
