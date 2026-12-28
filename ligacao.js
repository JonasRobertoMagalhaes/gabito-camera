'use strict';
// Liga o celular direto ao computador por WebRTC e leva os pedidos da página. Tudo o que é preciso vem depois do "#" do
// endereço (o QR), que o navegador não envia ao site. Sem servidor no meio: a "resposta" do computador é montada aqui.
// Também guarda no celular cada imagem que o computador ainda não respondeu.
const Ligacao = (() => {
  const VERSAO = 1;                                  // o programa do computador tem o mesmo número
  const PEDACO = 16 * 1024, FILA_MAXIMA = 1024 * 1024, ESPERA_LIGAR = 10000, ENTRE_TENTATIVAS = 2000, CAIDA = 5000;
  const SEM_LIGAR = 'O celular e o computador estão na mesma rede? Leia o QR de novo.';
  const SEM_LIGACAO = 'Sem ligação com o notebook. Nenhum cartão foi perdido. Ligue o Wi-Fi e continue.';
  const $ = id => document.getElementById(id);
  const pausa = ms => new Promise(r => setTimeout(r, ms));
  let alvo = null, pc = null, canal = null, pronto = false, ligando = false, parado = false, rodada = '';
  let jaLigou = false, numero = 0, estouros = 0, proxima = 0, aoLigar = () => {}, anota = () => {};
  const pendentes = new Map();

  function recado(texto, comBotao) {
    $('ligacao').hidden = !texto;
    $('recado').textContent = texto || '';
    $('denovo').hidden = !comBotao;
    if (!texto) $('tecnico').textContent = '';
  }

  function leEndereco() {
    const p = new URLSearchParams(location.hash.slice(1));
    const a = { ip: p.get('i'), porta: Number(p.get('p')), digital: p.get('f'), senha: p.get('s'), versao: Number(p.get('v')) };
    const certo = /^\d{1,3}(\.\d{1,3}){3}$/.test(a.ip || '') && a.porta > 0 && a.porta < 65536 &&
      /^[0-9A-Fa-f]{64}$/.test(a.digital || '') && /^[A-Za-z0-9]{22,}$/.test(a.senha || '');
    return certo ? a : null;
  }

  function outraVersao(doComputador) {
    parado = true;
    recado('Não combinam: esta página é da versão ' + VERSAO + ' e o programa do computador é da versão ' +
      (doComputador || 'antiga') + '. ' + (doComputador > VERSAO ? 'Ligue o celular à internet e abra o QR de novo, ' +
      'para a página se atualizar.' : 'Atualize o programa no computador.'), false);
  }

  function respostaDoComputador(oferta) {
    const mid = (/a=mid:(\S+)/.exec(oferta) || [0, '0'])[1];
    const digital = alvo.digital.toUpperCase().match(/../g).join(':');
    return ['v=0', 'o=- 1 2 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=ice-lite', 'a=group:BUNDLE ' + mid,
      'm=application ' + alvo.porta + ' UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 ' + alvo.ip, 'a=mid:' + mid,
      'a=ice-ufrag:gabito', 'a=ice-pwd:' + alvo.senha, 'a=fingerprint:sha-256 ' + digital, 'a=setup:passive',
      'a=sctp-port:5000', 'a=max-message-size:65536',
      'a=candidate:1 1 udp 2130706431 ' + alvo.ip + ' ' + alvo.porta + ' typ host', 'a=end-of-candidates', ''].join('\r\n');
  }

  async function detalhe(p) {
    let pedidos = 0, respostas = 0;
    try {
      (await p.getStats()).forEach(s => {
        if (s.type === 'candidate-pair') { pedidos += s.requestsSent || 0; respostas += s.responsesReceived || 0; }
      });
    } catch (e) { /* já fechada */ }
    return 'ICE ' + p.iceConnectionState + ' · ligação ' + p.connectionState + ' · pedidos ' + pedidos +
      ' · respostas ' + respostas;
  }

  // a ligação caiu (ou a tentativa falhou): o que esperava resposta é pedido de novo por quem pediu
  function derruba(p, motivo) {
    if (p !== pc) return;
    const estava = pronto;
    pronto = false; pc = null; ligando = false;
    p.close();
    for (const d of [...pendentes.values()]) d.erra(new Error('a ligação caiu'));
    proxima = performance.now() + ENTRE_TENTATIVAS;
    if (estava) { anota('LIGAÇÃO caiu: ' + motivo); recado(SEM_LIGACAO, false); }
  }

  function tenta() {
    if (parado || pronto || ligando) return;
    ligando = true;
    const inicio = performance.now();
    const p = pc = new RTCPeerConnection({ iceServers: [] });
    const c = canal = p.createDataChannel('gabito', { ordered: true });
    c.binaryType = 'arraybuffer';
    let relogioCaida = null;
    const falha = async motivo => {
      if (p !== pc) return;
      if (pronto) return derruba(p, motivo);
      const tecnico = await detalhe(p);
      if (p !== pc || pronto) return;
      derruba(p, motivo);
      if (jaLigou && !/^Senha errada/.test(motivo)) {       // caiu depois de ter ligado: as tentativas não mudam o recado
        recado(SEM_LIGACAO, true);
        $('tecnico').textContent = 'Se não voltar, leia o QR de novo.';
      } else {
        recado(/^Senha errada/.test(motivo) ? motivo : SEM_LIGAR, true);
        $('tecnico').textContent = tecnico + ' · ' + motivo;
      }
      anota('não liguei: ' + motivo + ' (' + tecnico + ')');
    };
    const relogio = setTimeout(() => { if (!pronto) falha('tempo esgotado'); }, ESPERA_LIGAR);
    p.onconnectionstatechange = () => {
      clearTimeout(relogioCaida);
      if (p.connectionState === 'failed' || p.connectionState === 'closed') falha(p.connectionState);
      if (p.connectionState === 'disconnected') relogioCaida = setTimeout(() => falha('sem resposta'), CAIDA);
    };
    c.onopen = () => c.send(JSON.stringify({ senha: alvo.senha, versao: VERSAO }));
    c.onclose = () => falha('o computador fechou a ligação');
    c.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.ok && m.versao === VERSAO) {
        clearTimeout(relogio);
        pronto = true; jaLigou = true; ligando = false; estouros = 0; rodada = m.rodada;
        recado('');
        anota('ligado em ' + ((performance.now() - inicio) / 1000).toFixed(1) + ' s · rodada ' + rodada);
        aoLigar();
      } else if (m.versao !== undefined && m.versao !== VERSAO) {
        clearTimeout(relogio);
        derruba(p, 'versões diferentes');
        outraVersao(m.versao);
      } else if (m.erro && !pronto) falha(m.erro);
      else if (pendentes.has(m.id)) pendentes.get(m.id).responde(m);
    };
    p.createOffer()
      .then(o => p.setLocalDescription(o))
      .then(() => p.setRemoteDescription({ type: 'answer', sdp: respostaDoComputador(p.localDescription.sdp) }))
      .catch(e => falha('este navegador recusou a ligação direta: ' + e.message));
  }

  // Um pedido. Erro com .codigo = o computador respondeu que não; sem .codigo = não se sabe se chegou (pedir de novo).
  // "ms" é o tempo sem andar: enquanto os bytes estão saindo, o relógio recomeça.
  function envia(caminho, corpo, cab, ms, corta) {
    return new Promise((certo, errado) => {
      const id = ++numero;
      let relogio = null, feito = false;
      const fim = () => {
        feito = true; clearTimeout(relogio); pendentes.delete(id);
        if (corta) corta.removeEventListener('abort', cortado);
      };
      const erra = e => { if (!feito) { fim(); errado(e); } };
      const cortado = () => erra(new DOMException('cortado', 'AbortError'));
      const vigia = () => {
        clearTimeout(relogio);
        if (feito) return;                    // já respondido: não religa o relógio
        relogio = setTimeout(() => {
          erra(new DOMException('sem resposta em ' + ms / 1000 + ' s', 'TimeoutError'));
          if (++estouros >= 2 && pc) derruba(pc, 'o computador parou de responder');
        }, ms);
      };
      pendentes.set(id, {
        erra,
        responde(m) {
          if (feito) return;
          fim(); estouros = 0;
          if (m.s < 300) return certo(m.d);
          const e = new Error(m.d.erro || m.s);
          e.codigo = m.s;
          errado(e);
        }
      });
      if (corta) corta.addEventListener('abort', cortado);
      vigia();
      (async () => {
        for (let i = 0; !pronto && !feito && i < 20; i++) await pausa(100);
        if (feito) return;
        if (!pronto) return erra(new Error('sem ligação com o computador'));
        const dados = corpo === null ? new Uint8Array(0) : new Uint8Array(await new Blob([corpo]).arrayBuffer());
        const c = canal;
        if (feito) return;
        c.send(JSON.stringify({ id, c: caminho, cab: cab || {}, n: dados.length }));
        for (let i = 0; i < dados.length && !feito; i += PEDACO) {
          while (c.bufferedAmount > FILA_MAXIMA && c.readyState === 'open' && !feito) {
            const antes = c.bufferedAmount;
            await pausa(50);
            if (c.bufferedAmount < antes) vigia();
          }
          const parte = dados.subarray(i, i + PEDACO), pacote = new Uint8Array(4 + parte.length);
          new DataView(pacote.buffer).setUint32(0, id);
          pacote.set(parte, 4);
          if (c.readyState !== 'open') return erra(new Error('a ligação caiu no meio do envio'));
          c.send(pacote);
        }
        while (!feito && c.readyState === 'open' && c.bufferedAmount > 0) {
          const antes = c.bufferedAmount;
          await pausa(200);
          if (c.bufferedAmount < antes) vigia();
        }
      })().catch(erra);
    });
  }

  function inicia(quandoLigar, passo) {
    anota = passo;
    let chamou = false;
    aoLigar = () => { if (!chamou) { chamou = true; quandoLigar(); } };
    alvo = leEndereco();
    if (!alvo) return recado('Abra pelo QR: ligue o programa no computador e aponte a câmera do celular para o QR dele.', false);
    if (!window.RTCPeerConnection) return recado('Este navegador não faz ligação direta (WebRTC).', false);
    if (alvo.versao !== VERSAO) return outraVersao(alvo.versao);
    $('denovo').onclick = () => { proxima = 0; if (!jaLigou) recado('Ligando…', false); if (pc && !pronto) derruba(pc, 'tentar de novo'); tenta(); };
    recado('Ligando ao computador…', false);
    tenta();
    setInterval(() => { if (performance.now() >= proxima) tenta(); }, 500);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { proxima = 0; tenta(); } });
  }

  return { inicia, envia, ligado: () => pronto, rodada: () => rodada };
})();

// Imagens ainda sem resposta do computador (sobrevivem a fechar e recarregar a página).
const Guardados = (() => {
  let banco = null;
  const abre = () => banco || (banco = new Promise((certo, errado) => {
    const p = indexedDB.open('gabito-camera', 1);
    p.onupgradeneeded = () => p.result.createObjectStore('pendentes', { keyPath: 'id' });
    p.onsuccess = () => certo(p.result);
    p.onerror = () => errado(p.error);
  }));
  async function faz(modo, acao) {
    try {
      const t = (await abre()).transaction('pendentes', modo);
      const pedido = acao(t.objectStore('pendentes'));
      return await new Promise((certo, errado) => {
        t.oncomplete = () => certo(pedido.result);
        t.onerror = t.onabort = () => errado(t.error);
      });
    } catch (e) { return null; }                       // sem armazenamento: segue só na memória
  }
  return {
    poe: (id, imagem, cab) => faz('readwrite', s => s.put({ id, imagem, cab, rodada: Ligacao.rodada(), quando: Date.now() })),
    tira: id => faz('readwrite', s => s.delete(id)),
    todos: async () => ((await faz('readonly', s => s.getAll())) || []).sort((a, b) => a.quando - b.quando)
  };
})();
