'use strict';
// Liga o celular direto ao notebook por WebRTC. Tudo o que é preciso vem depois do "#" do endereço (o QR), que o navegador
// não envia ao site. Sem servidor no meio: a "resposta" do notebook é montada aqui.
const $ = id => document.getElementById(id);
const PEDACO = 16 * 1024, FILA_MAXIMA = 1024 * 1024, ESPERA_LIGAR = 15000, ESPERA_RECEBER = 60000;
let alvo = null, pc = null, canal = null, ligando = null, pendente = null, avisa = null;

function mostra(estado, detalhe, cor) {
  $('estado').textContent = estado;
  $('estado').className = cor || '';
  $('detalhe').textContent = detalhe || '';
}

function botao(ligado) {
  $('foto').disabled = !ligado;
  $('botao').classList.toggle('desligado', !ligado);
}

function leEndereco() {
  const p = new URLSearchParams(location.hash.slice(1));
  const a = { ip: p.get('i'), porta: Number(p.get('p')), digital: p.get('f'), senha: p.get('s') };
  const certo = /^\d{1,3}(\.\d{1,3}){3}$/.test(a.ip || '') && a.porta > 0 && a.porta < 65536 &&
    /^[0-9A-Fa-f]{64}$/.test(a.digital || '') && /^[A-Za-z0-9]{22,}$/.test(a.senha || '');
  return certo ? a : null;
}

function respostaDoNotebook(oferta) {
  const mid = (/a=mid:(\S+)/.exec(oferta) || [0, '0'])[1];
  const digital = alvo.digital.toUpperCase().match(/../g).join(':');
  return ['v=0', 'o=- 1 2 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=ice-lite', 'a=group:BUNDLE ' + mid,
    'm=application ' + alvo.porta + ' UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 ' + alvo.ip, 'a=mid:' + mid,
    'a=ice-ufrag:gabito', 'a=ice-pwd:' + alvo.senha, 'a=fingerprint:sha-256 ' + digital, 'a=setup:passive',
    'a=sctp-port:5000', 'a=max-message-size:65536',
    'a=candidate:1 1 udp 2130706431 ' + alvo.ip + ' ' + alvo.porta + ' typ host', 'a=end-of-candidates', ''].join('\r\n');
}

async function motivoDaFalha(p) {
  let pedidos = 0, respostas = 0;
  (await p.getStats()).forEach(s => {
    if (s.type === 'candidate-pair') { pedidos += s.requestsSent || 0; respostas += s.responsesReceived || 0; }
  });
  $('tecnico').textContent = 'ICE ' + p.iceConnectionState + ' · ligação ' + p.connectionState +
    ' · pedidos ' + pedidos + ' · respostas ' + respostas;
  if (['connected', 'completed'].includes(p.iceConnectionState) || respostas > 0)
    return 'O notebook respondeu, mas a ligação protegida não fechou. Leia o QR de novo.';
  return 'O celular não recebeu resposta do notebook. Veja: os dois na mesma rede (Wi-Fi ou ponto de acesso); o teste ligado ' +
    'no notebook; este QR é o de agora; o navegador pode usar a rede local.';
}

function liga() {
  if (canal && canal.readyState === 'open') return Promise.resolve();
  if (ligando) return ligando;
  ligando = new Promise((certo, errado) => {
    if (pc) { pc.onconnectionstatechange = null; pc.close(); }
    const inicio = performance.now();
    const p = pc = new RTCPeerConnection({ iceServers: [] });
    const c = canal = p.createDataChannel('foto', { ordered: true });
    c.binaryType = 'arraybuffer';
    let feito = false, ligou = false;          // feito: já se sabe se ligou; ligou: deu certo (só então pode "cair")
    const falha = async motivo => {
      if (feito) return;
      feito = true;
      clearTimeout(relogio);
      const texto = motivo || await motivoDaFalha(p);
      p.close();
      errado(new Error(texto));
    };
    const relogio = setTimeout(() => falha(), ESPERA_LIGAR);
    p.onconnectionstatechange = () => {
      if (p.connectionState === 'failed') falha();
      if (ligou && ['failed', 'closed', 'disconnected'].includes(p.connectionState) && p === pc) caiu();
    };
    c.onopen = () => c.send(JSON.stringify({ senha: alvo.senha }));
    c.onclose = () => { if (!feito) falha('O notebook fechou a ligação.'); else if (ligou && p === pc) caiu(); };
    c.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.ok && !feito) {
        feito = ligou = true;
        clearTimeout(relogio);
        $('tecnico').textContent = 'Ligou em ' + ((performance.now() - inicio) / 1000).toFixed(1) + ' s';
        certo();
      } else if (m.erro && !feito) falha(m.erro);
      else if (avisa) avisa(m);
    };
    p.createOffer()
      .then(o => p.setLocalDescription(o))
      .then(() => p.setRemoteDescription({ type: 'answer', sdp: respostaDoNotebook(p.localDescription.sdp) }))
      .catch(e => falha('Este navegador recusou a ligação direta: ' + e.message));
  }).finally(() => { ligando = null; });
  return ligando;
}

function caiu() {
  if (avisa) avisa({ erro: 'a ligação caiu no meio do envio' });
  else if (!pendente) {
    mostra('Desligado', 'A ligação com o notebook fechou.', 'ruim');
    botao(false);
    $('denovo').hidden = false;
  }
}

async function envia(arquivo) {
  const dados = await arquivo.arrayBuffer();
  const inicio = performance.now();
  let fim = null;
  const resposta = new Promise(r => { fim = r; });
  let relogio = null;
  const vigia = () => { clearTimeout(relogio); relogio = setTimeout(() => fim({ erro: 'o notebook parou de responder' }), ESPERA_RECEBER); };
  avisa = m => { if (m.recebida !== undefined || m.erro) fim(m); };
  try {
    vigia();
    canal.send(JSON.stringify({ foto: { bytes: dados.byteLength } }));
    canal.bufferedAmountLowThreshold = FILA_MAXIMA / 2;
    let acabou = false;
    resposta.then(() => { acabou = true; });
    for (let i = 0; i < dados.byteLength && !acabou; i += PEDACO) {
      if (canal.bufferedAmount > FILA_MAXIMA) {
        await Promise.race([resposta, new Promise(r => { canal.onbufferedamountlow = r; })]);
        vigia();
        mostra('Enviando ' + Math.round(100 * i / dados.byteLength) + '%');
      }
      if (canal.readyState !== 'open') throw new Error('a ligação caiu no meio do envio');
      canal.send(dados.slice(i, i + PEDACO));
    }
    const m = await resposta;
    if (m.erro) throw new Error(m.erro);
    if (m.recebida !== dados.byteLength) throw new Error('o tamanho que chegou é diferente do enviado');
    const s = (performance.now() - inicio) / 1000, mb = dados.byteLength / 1e6;
    const n = x => x.toFixed(1).replace('.', ',');
    mostra('Recebida', n(mb) + ' MB em ' + n(s) + ' s (' + n(mb / s) + ' MB/s)', 'bom');
  } finally {
    clearTimeout(relogio);
    avisa = null;
  }
}

async function tenta() {
  $('denovo').hidden = true;
  botao(false);
  try {
    if (!pendente) mostra('Ligando…');
    await liga();
    if (pendente) {
      mostra('Enviando…');
      await envia(pendente);
      pendente = null;
    } else mostra('Ligado ao notebook', 'Toque em "Tirar foto".', 'bom');
    botao(true);
  } catch (e) {
    mostra('Não deu certo', e.message, 'ruim');
    $('denovo').hidden = false;
  }
}

function comeca() {
  alvo = leEndereco();
  if (!alvo) return mostra('Abra pelo QR', 'Ligue o teste no notebook e aponte a câmera do celular para o QR dele.', 'ruim');
  if (!window.RTCPeerConnection) return mostra('Não deu certo', 'Este navegador não faz ligação direta (WebRTC).', 'ruim');
  tenta();
}

$('foto').addEventListener('change', () => {
  const arquivo = $('foto').files[0];
  if (!arquivo) return;
  pendente = arquivo;                       // enquanto a câmera estava aberta a ligação pode ter caído: liga() refaz
  $('foto').value = '';
  tenta();
});
$('denovo').addEventListener('click', tenta);
addEventListener('hashchange', () => location.reload());
comeca();
