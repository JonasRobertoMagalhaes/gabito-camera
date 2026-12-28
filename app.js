'use strict';
// A câmera ao vivo: o mesmo comportamento da página de teste local, com os envios pela ligação direta (ligacao.js).
const INTERVALO_MS = 330;      // um quadro pequeno ao notebook, umas 3 vezes por segundo
const INTERVALO_LENDO_MS = 500;// enquanto envia e lê, menos quadros para não disputar o Wi-Fi
const LADO_QUADRO = 1200;      // lado maior do quadro pequeno
const SEGUIDOS = 2;            // cartão inteiro neste número de quadros seguidos = fotografa
const SAIU_MS = 1000;          // sem QR à vista por este tempo = o cartão saiu
const MARGEM = 0.15;           // margem do recorte em volta das 4 marcas (fração do lado maior)
const TENTATIVAS = 3;
const BOTAO_MS = 8000;         // sem achar o cartão por este tempo = mostra o botão Fotografar
const VISTO_MS = 2000;         // aviso há menos que isto na tela não vale como "mandar assim mesmo" ao passar o próximo
const ENVIO_MS = 15000;        // um envio sem resposta neste tempo é repetido
const AVISA_SEM_CONEXAO_MS = 8000;
const PRAZO_REPETIR_MS = 10000; // "Passar de novo" sem foto boa neste tempo = diz o motivo e pergunta
const CORES = {vermelho: '#ff2d2d', amarelo: '#ffd000', verde: '#18e05a'};

const q = new URLSearchParams(location.search);      // só para os testes; o que liga vem depois do "#"
const $ = id => document.getElementById(id);
const video = $('video'), traco = $('traco');

let fluxo = null, audio = null;
let ocupado = false, armado = true, pedido = false, seguidos = 0, semQR = 0;
let estado = 'procurando';          // procurando | enviando | recebido | falhou
let enviando = false, olhando = null, quadrosNoEnvio = 0, perguntando = false, ultimoEstado = 0;
const pagina = Math.random().toString(36).slice(2, 10);
let envios = 0, cartoes = [];       // o que o notebook diz de cada cartão recebido
const fotos = {};                   // miniatura de cada imagem recebida, pelo id dela
const resolvidos = new Set();       // avisos já respondidos
let repetidos = {};
let prazoRepetir = 0, semFoto = '';                  // semFoto: o motivo mostrado quando o prazo acaba
let vistoRepetindo = '', recusaRepetindo = '';
let repetir = null, mostrado = null, mostradoEm = 0, notas = new Set(), achadoEm = performance.now();
let guardado = null;                // último quadro inteiro com o cartão: {bmp, marcas}
let desenho = null, desenhoEm = 0;  // último contorno recebido
let visto = null, ultimoTempo = -1, paradoDesde = 0, fila = Promise.resolve();
let somLigado = true;
try { somLigado = localStorage.getItem('som') !== 'nao'; } catch (e) { /* sem armazenamento */ }

const espera = ms => new Promise(r => setTimeout(r, ms));
function leSessao(chave) { try { return sessionStorage.getItem(chave) || ''; } catch (e) { return ''; } }
function anotaSessao(chave, valor) { try { sessionStorage.setItem(chave, valor); } catch (e) { /* sem armazenamento */ } }
const seg = t0 => (performance.now() - t0) / 1000;

function comTempo(promessa, ms, nome) {
  let relogio;
  const limite = new Promise((_, erro) => relogio = setTimeout(() =>
    erro(new Error(nome + ' não respondeu em ' + ms / 1000 + ' s')), ms));
  return Promise.race([promessa, limite]).finally(() => clearTimeout(relogio));
}

const envia = (caminho, corpo, cab, ms, corta) => Ligacao.envia(caminho, corpo, cab, ms, corta);

// cada passo e cada erro vai para o notebook, em ordem, sem segurar a página
function passo(texto) {
  const linha = (performance.now() / 1000).toFixed(1) + 's ' + texto;
  fila = fila.then(async () => {                        // sem conexão, guarda e insiste: nada some do registro
    for (;;) {
      try { return await envia('/passo', linha, {}, 5000); }
      catch (e) { if (e.codigo) return; await espera(2000); }
    }
  });
}
window.onerror = (m, a, l) => passo('ERRO na página: ' + m + ' (linha ' + l + ')');
window.onunhandledrejection = e => passo('ERRO sem tratamento: ' + e.reason);
document.addEventListener('visibilitychange', () => passo('página ' + document.visibilityState));

function diz(grande, extra) {
  $('grande').textContent = grande;
  if (extra !== undefined) $('extra').textContent = extra;
}

// ---------------- som e vibração
function mostraSom() { $('som').textContent = somLigado ? '🔊 Som ligado' : '🔇 Som desligado'; }
$('som').onclick = () => {
  somLigado = !somLigado; mostraSom();
  try { localStorage.setItem('som', somLigado ? 'sim' : 'nao'); } catch (e) { /* idem */ }
};
function ligaAudio() {
  try { audio = audio || new AudioContext(); audio.resume(); } catch (e) { passo('sem áudio: ' + e.message); }
}
function bipa(notas) {                 // [[frequência, começo, duração], ...]
  if (!somLigado || !audio || audio.state !== 'running') return;
  for (const [hz, quando, dura] of notas) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = hz; o.type = hz < 500 ? 'square' : 'sine'; g.gain.value = 0.3;
    o.connect(g); g.connect(audio.destination);
    o.start(audio.currentTime + quando); o.stop(audio.currentTime + quando + dura);
  }
}
function avisa() {
  const vibrou = navigator.vibrate ? navigator.vibrate(200) : false;
  bipa([[1200, 0, 0.12]]);
  passo('aviso de recebido: vibrar ' + vibrou + ', som ' + (somLigado ? (audio ? audio.state : 'sem áudio') : 'desligado'));
}
function avisaRuim() {                 // três graves e vibração longa: a imagem não chegou
  if (navigator.vibrate) navigator.vibrate([500, 150, 500, 150, 500]);
  bipa([[220, 0, 0.35], [180, 0.45, 0.35], [150, 0.9, 0.6]]);
}
function avisaConferir() {             // dois pares médios: diferente do "recebido" e do "não chegou"
  const vibrou = navigator.vibrate ? navigator.vibrate([200, 100, 200, 100, 200]) : false;
  bipa([[660, 0, 0.15], [440, 0.18, 0.15], [660, 0.45, 0.15], [440, 0.63, 0.25]]);
  passo('som de conferir: vibrar ' + vibrou);
}

// a faixa vermelha (imagem que NÃO chegou) fica na tela até tocar em "Entendi"
function alarme(chave, texto) {
  const d = document.createElement('div');
  d.dataset.chave = chave;
  d.textContent = texto;
  const b = document.createElement('button');
  b.textContent = 'Entendi';
  b.onclick = () => d.remove();
  d.appendChild(b);
  tiraAlarme(chave);
  $('problema').appendChild(d);
  avisaRuim();
  passo('ALARME na tela: ' + texto);
}
function tiraAlarme(chave) { [...$('problema').children].forEach(d => { if (d.dataset.chave === chave) d.remove(); }); }

// ---------------- aviso amarelo (não para a fila)
function botaoDe(texto, faz) {
  const b = document.createElement('button');
  b.textContent = texto;
  b.onclick = () => { ligaAudio(); faz(); };
  return b;
}

function mandaAssim(c, sozinho) {
  resolvidos.add(c.id);
  passo(c.num + 'º cartão: ' + (sozinho ? 'passou o próximo, vale mandar assim mesmo' : 'mandar assim mesmo'));
  envia('/assim', JSON.stringify({id: c.id, sozinho: sozinho}), {}, 5000).catch(() => resolvidos.delete(c.id));
  mostraAviso();
}

function mostraAviso() {
  const a = $('aviso');
  const fila = cartoes.filter(c => c.perguntar && !resolvidos.has(c.id));
  const c = repetir ? null : fila[0];
  const chave = repetir ? 'r' + repetir.num + semFoto : c ? 'c' + c.id : '';
  const mais = fila.length > 1 ? ' (mais ' + (fila.length - 1) + ')' : '';
  if (a.dataset.chave === chave + mais) return;
  const novo = c && (!mostrado || mostrado.id !== c.id);
  a.dataset.chave = chave + mais; a.textContent = ''; a.hidden = !chave;
  if (novo) mostradoEm = performance.now();
  mostrado = c || null;
  if (!chave) return;
  const alvo = repetir || c;
  a.append(!repetir ? alvo.num + 'º cartão: ' + alvo.falta + mais :
    semFoto ? alvo.num + 'º cartão: não saiu foto boa. Motivo: ' + semFoto : 'Mostre o ' + alvo.num + 'º cartão de novo');
  if (fotos[alvo.id]) { const i = document.createElement('img'); i.src = fotos[alvo.id]; a.append(i); }
  if (repetir && semFoto) a.append(botaoDe('Tentar de novo', () => {
    passo(repetir.num + 'º cartão: tentar de novo');
    rearma();
    mostraAviso();
  }), botaoDe('Mandar assim mesmo', desisteDeRepetir));
  else if (repetir) a.append(botaoDe('Cancelar', desisteDeRepetir));
  else {
    a.append(botaoDe('Passar de novo', () => {
      repetir = c; resolvidos.add(c.id);
      passo(c.num + 'º cartão: passar de novo');
      rearma();
      mostraAviso();
    }), botaoDe('Mandar assim mesmo', () => mandaAssim(c, false)));
    if (novo) { avisaConferir(); passo('AVISO na tela: ' + c.num + 'º cartão: ' + c.falta); }
  }
}

// tira o verde e fotografa de novo, mesmo que o cartão não tenha saído da frente
function rearma() {
  armado = true; seguidos = 0; semQR = 0; solta();
  prazoRepetir = performance.now() + PRAZO_REPETIR_MS;
  semFoto = ''; vistoRepetindo = ''; recusaRepetindo = '';
  if (ocupado) return;
  estado = 'procurando';
  diz('Mostre o ' + repetir.num + 'º cartão de novo', '');
  pinta();
}

function desisteDeRepetir() {
  const r = repetir;
  repetir = null; semFoto = '';
  armado = false;                    // o cartão que ficou na frente não pode entrar como um cartão novo
  if (!ocupado) {                    // com uma foto a caminho, o resultado sai quando ela for lida
    resultado(r.num + 'º cartão: ainda não deu para ler; ficou para a conferência', false);
    diz('Pode passar para o próximo', '');
  }
  mandaAssim(r, false);
}

// passou o prazo sem foto boa: para de disparar, diz o motivo e pergunta
function confereRepeticao() {
  if (!repetir || ocupado || semFoto || performance.now() < prazoRepetir) return;
  semFoto = !Ligacao.ligado() ? 'sem ligação com o computador' :
    recusaRepetindo || vistoRepetindo || 'a câmera não está respondendo';
  armado = false; estado = 'falhou'; solta();
  passo(repetir.num + 'º cartão: ' + PRAZO_REPETIR_MS / 1000 + ' s sem foto boa: ' + semFoto);
  avisaConferir();
  diz('Não saiu foto boa', semFoto);
  mostraAviso();
  pinta();
}
setInterval(confereRepeticao, 500);

function resultado(texto, certo) {
  const caixaDoTexto = $('resultado'), linha = document.createElement('div');
  linha.textContent = texto;
  linha.className = certo ? 'bom' : 'ruim';
  if (performance.now() - resultadoEm > 3000) caixaDoTexto.textContent = '';
  caixaDoTexto.append(linha);
  resultadoEm = performance.now();
  if (certo) avisa(); else avisaConferir();
  passo('RESULTADO na tela: ' + texto);
}
let resultadoEm = -1e9;

// cartões repetidos cuja leitura ainda não saiu: id da imagem nova -> número do cartão que se pediu de novo
function confereRepetidos() {
  for (const [id, num] of Object.entries(repetidos)) {
    const c = cartoes.find(c => String(c.id) === id);
    if (!c || c.situacao === 'na fila') continue;
    delete repetidos[id];
    anotaSessao('repetidos', JSON.stringify(repetidos));
    const nao = num + 'º cartão: ainda não deu para ler; ficou para a conferência';
    if (c.situacao === 'substituido') resultado(nao, false);
    else if (c.num === num) resultado(c.situacao === 'lido' ? num + 'º cartão: agora deu certo' : nao, c.situacao === 'lido');
    else resultado(nao + '. O que passou agora é outro: contei como o ' + c.num + 'º' +
      (c.situacao === 'lido' ? ', e deu certo' : ''), false);
  }
}

// de cada número, vale a imagem mais nova que não foi substituída
function valendo() {
  const v = new Map();
  cartoes.forEach(c => { if (c.situacao !== 'substituido') v.set(c.num, c); });
  return [...v.values()];
}
const proximo = () => Math.max(0, ...cartoes.map(c => c.num)) + 1;

// a mesma conta da janela "Celular" do Gabito: de cada número, o grupo que o computador deu à imagem que vale
function contador() {
  const v = valendo(), quantos = g => v.filter(c => c.grupo === g).length;
  $('contador').textContent = 'Recebidos: ' + v.length + ' · Sem dúvidas: ' + quantos('sem') +
    ' · Com dúvidas: ' + quantos('com') + ' · Não lidos: ' + quantos('nao') +
    (quantos('repetido') ? ' · Já lidos antes: ' + quantos('repetido') : '');
}

// o cartão já está no notebook e só falta a leitura: recado calmo, sem a faixa vermelha e o som de "não chegou"
function esperandoLeitura(falta) {
  const e = $('espera'), um = falta.length === 1;
  const texto = !falta.length ? '' : um ? 'O ' + falta[0] + ' cartão chegou ao notebook. Só falta a resposta da leitura.' :
    'Os cartões ' + falta.join(', ') + ' chegaram ao notebook. Só falta a resposta da leitura.';
  if (texto && e.textContent !== texto) passo('recado na tela: ' + texto);
  e.textContent = texto;
  e.hidden = !texto;
}

// pergunta ao notebook como anda a fila
async function perguntaFila() {
  ultimoEstado = performance.now();
  if (perguntando) return;
  perguntando = true;
  try {
    const d = await envia('/estado', null, {}, 4000);
    cartoes = d.cartoes;
    esperandoLeitura([]);
    contador();
    confereRepetidos();
    mostraAviso();
    for (const c of cartoes) {
      if (c.nota && !notas.has(c.id)) { notas.add(c.id); $('extra').textContent = c.nota; passo(c.nota); }
    }
    const ultimo = [...cartoes].reverse().find(c => c.situacao === 'lido');
    if (ultimo) $('ultimo').textContent = 'Último lido: o ' + ultimo.num + 'º, ' + ultimo.frase.replace('Lido: ', '');
    falhasEstado = 0;
  } catch (e) {
    const falta = cartoes.filter(c => c.situacao === 'na fila').map(c => c.num + 'º');
    if (++falhasEstado >= 3) esperandoLeitura(falta);
  } finally { perguntando = false; }
}
let falhasEstado = 0;

// ---------------- contorno
function cor() {
  if (estado === 'enviando') return 'amarelo';
  if (estado === 'recebido') return 'verde';
  return desenho && desenho.cartao && armado ? 'amarelo' : 'vermelho';
}

function pinta() {
  const c = traco.getContext('2d'), L = traco.width, A = traco.height;
  c.clearRect(0, 0, L, A);
  const nome = cor(), esp = Math.max(6, Math.round(Math.max(L, A) / 110));
  c.strokeStyle = CORES[nome]; c.fillStyle = CORES[nome]; c.lineWidth = esp; c.lineJoin = 'round';
  traco.dataset.cor = nome;
  if (!desenho || !desenho.previstas || performance.now() - desenhoEm > 1200) {
    c.strokeRect(esp, esp, L - 2 * esp, A - 2 * esp);            // nada achado: moldura
    return;
  }
  const falta = !desenho.cartao;
  const pontos = desenho.previstas.map((p, i) => desenho.marcas[i] || p).map(p => [p[0] * L, p[1] * A]);
  // em volta do centro, para ligar as marcas em ordem com o cartão torto ou de cabeça para baixo
  const cx = pontos.reduce((s, p) => s + p[0], 0) / 4, cy = pontos.reduce((s, p) => s + p[1], 0) / 4;
  pontos.sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  c.setLineDash(falta && estado !== 'recebido' ? [3 * esp, 2 * esp] : []);
  c.beginPath();
  pontos.forEach((p, i) => i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]));
  c.closePath(); c.stroke();
  c.setLineDash([]);
  desenho.marcas.forEach(m => { if (m) c.fillRect(m[0] * L - 1.5 * esp, m[1] * A - 1.5 * esp, 3 * esp, 3 * esp); });
}

// ---------------- câmera
async function abreCamera() {
  if (fluxo) fluxo.getTracks().forEach(t => t.stop());
  if (!navigator.mediaDevices) throw new Error('este navegador não libera a câmera (use o Chrome, com https)');
  passo('pedindo a câmera');
  fluxo = await navigator.mediaDevices.getUserMedia({
    audio: false, video: {facingMode: {ideal: 'environment'}, width: {ideal: 4096}, height: {ideal: 3072}}});
  const trilha = fluxo.getVideoTracks()[0];
  ['ended', 'mute', 'unmute'].forEach(n => trilha.addEventListener(n, () => passo('câmera: ' + n)));
  video.srcObject = fluxo;
  await video.play();
  passo('vídeo ' + video.videoWidth + 'x' + video.videoHeight + ' · ' + trilha.label + ' · ' + navigator.userAgent);
  $('modo').textContent = 'vídeo ' + video.videoWidth + '×' + video.videoHeight +
    (q.get('imagem') === 'inteira' ? ' · envia a imagem INTEIRA' : ' · envia o recorte do cartão');
}

// uma falha em gerar imagem (o que parou a rodada "dia": o vídeo andava, mas toBlob não respondia)
function daCamera(promessa, nome) {
  return comTempo(promessa, 5000, nome).catch(e => { e.camera = true; throw e; });
}
const quadroDoVideo = () => daCamera(createImageBitmap(video), 'o quadro da câmera');

async function jpeg(tela, qualidade) {
  const b = await daCamera(new Promise((ok, erro) => tela.toBlob(b => b ? ok(b) : erro(new Error('quadro vazio')),
    'image/jpeg', qualidade)), 'toBlob');
  semImagem = 0; reinicios = 0;
  return b;
}
let semImagem = 0, reinicios = 0;

// duas falhas seguidas = reinicia a câmera; se nem assim voltar, recarrega a página (as imagens por enviar ficam guardadas)
async function semImagens(e) {
  if (++semImagem < 2) return;
  semImagem = 0;
  if (++reinicios > 2) {
    passo('CÂMERA: continua sem gerar imagens depois de 2 reinícios: recarregando a página');
    anotaSessao('travou', '1');
    await Promise.race([fila, espera(3000)]);
    location.reload();
    return espera(60000);
  }
  passo('CÂMERA: parou de gerar imagens (' + e.message + '): reiniciando (' + reinicios + 'º reinício)');
  diz('A câmera travou', 'Reiniciando…');
  solta();
  try {
    await comTempo(abreCamera(), 8000, 'reabrir a câmera');
    passo('CÂMERA: reiniciada');
  } catch (erro) { passo('CÂMERA: não reabriu: ' + erro.message); }
}

function tela(largura, altura) {
  const t = document.createElement('canvas');
  t.width = largura; t.height = altura;
  return t;
}

// caixa do recorte, em pixels do quadro inteiro (a mesma conta de provar_recorte.py)
function caixa(bmp, marcas) {
  if (!marcas || q.get('imagem') === 'inteira') return [0, 0, bmp.width, bmp.height];
  const xs = marcas.map(p => p[0] * bmp.width), ys = marcas.map(p => p[1] * bmp.height);
  const m = MARGEM * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const x0 = Math.floor(Math.max(0, Math.min(...xs) - m) / 16) * 16;
  const y0 = Math.floor(Math.max(0, Math.min(...ys) - m) / 16) * 16;
  return [x0, y0, Math.floor(Math.min(bmp.width, Math.max(...xs) + m)) - x0,
          Math.floor(Math.min(bmp.height, Math.max(...ys) + m)) - y0];
}

function nitidez(quadro) {
  const [x, y, l, a] = caixa(quadro.bmp, quadro.marcas);
  const t = tela(640, Math.max(1, Math.round(640 * a / l)));
  const c = t.getContext('2d', {willReadFrequently: true});
  c.drawImage(quadro.bmp, x, y, l, a, 0, 0, t.width, t.height);
  const d = c.getImageData(0, 0, t.width, t.height).data;
  let s = 0;
  for (let i = 4; i < d.length; i += 4) s += (d[i + 1] - d[i - 3]) ** 2;
  return s;
}

async function prepara(quadro) {
  const [x, y, l, a] = caixa(quadro.bmp, quadro.marcas);
  const t = tela(l, a);
  t.getContext('2d').drawImage(quadro.bmp, x, y, l, a, 0, 0, l, a);
  const inteira = l === quadro.bmp.width && a === quadro.bmp.height;
  const mini = tela(320, Math.round(320 * a / l));        // para mostrar QUAL cartão falhou
  mini.getContext('2d').drawImage(t, 0, 0, mini.width, mini.height);
  return [await jpeg(t, 0.95), inteira ? 'inteira' : 'recorte', mini.toDataURL('image/jpeg', 0.7)];
}

// ---------------- envio
// Só sai daqui quando o notebook confirma que recebeu (ou recusou). Sem conexão, guarda a imagem e insiste.
async function entrega(imagem, cab) {
  await Guardados.poe(cab['X-Id'], imagem, cab);
  const inicio = performance.now();
  const qual = (cab['X-Repete'] || proximo()) + 'º cartão';
  let avisou = false;
  for (;;) {
    const t = performance.now();
    try {
      const d = await envia('/foto', imagem, cab, ENVIO_MS);
      if (avisou) tiraAlarme('envio');
      await Guardados.tira(cab['X-Id']);
      return [d, seg(t)];
    } catch (e) {
      if (e.codigo) { await Guardados.tira(cab['X-Id']); throw e; }      // o computador respondeu: não insiste
      passo('envio falhou (' + e.name + '): tento de novo');
      diz('Sem conexão', 'Guardei o ' + qual + ' e estou tentando enviar. Não feche a página.');
      if (!avisou && seg(inicio) * 1000 >= AVISA_SEM_CONEXAO_MS) {
        avisou = true;
        alarme('envio', 'O notebook ainda não confirmou o ' + qual + '. Ele está guardado no celular e sigo tentando: ' +
          'espere o verde.');
      }
      await espera(1500);
    }
  }
}

async function dispara(disparo, quadro) {
  if (ocupado) return;
  ocupado = true; armado = false; estado = 'enviando'; pinta();
  diz('Enviando', '');
  const inicio = performance.now();
  passo('disparo: ' + disparo);
  // passou o próximo sem responder: o aviso que estava na tela vale "mandar assim mesmo"
  if (!repetir && mostrado && inicio - mostradoEm >= VISTO_MS) mandaAssim(mostrado, true);
  if (performance.now() - resultadoEm > 3000) $('resultado').textContent = '';
  const velho = repetir;
  if (velho && semFoto) { semFoto = ''; mostraAviso(); }
  let aceito = null, motivo = '';
  for (let n = 1; n <= TENTATIVAS && !aceito; n++) {
    try {
      if (n > 1) { diz('Enviando', 'tentativa ' + n + ' de ' + TENTATIVAS + ': ' + motivo); await espera(400); }
      const t0 = performance.now();
      // 1ª vez: o quadro em que o cartão foi achado, recortado. Depois (ou pelo botão): um quadro novo, inteiro.
      if (n > 1 || !quadro) quadro = {bmp: await quadroDoVideo(), marcas: null};
      const [imagem, envio, mini] = await prepara(quadro);
      quadro.bmp.close();
      const preparar = seg(t0);
      // o envio usa a rede sozinho: corta o quadro que estiver a caminho e não manda outros
      enviando = q.get('quadros') !== 'sempre';
      if (enviando && olhando) olhando.abort();
      quadrosNoEnvio = 0;
      const cab = {'X-Id': pagina + '-' + (++envios), 'X-Envio': envio, 'X-Disparo': disparo,
        'X-Tentativa': String(n), 'X-Preparar': preparar.toFixed(3)};
      if (velho) cab['X-Repete'] = String(velho.num);
      const [d, ida] = await entrega(imagem, cab).finally(() => enviando = false);
      const enviar = Math.max(0.001, ida - d.conferir_s), verde = seg(inicio), kbs = Math.round(imagem.size / 1024 / enviar);
      passo('tentativa ' + n + ' (' + envio + ' ' + d.largura + 'x' + d.altura + ', ' + Math.round(imagem.size / 1024) +
        ' kB): ' + (d.aceito ? 'recebido o ' + d.n + 'º' : 'recusada: ' + d.motivo) + ' · preparar ' + preparar.toFixed(1) +
        ' s, enviar ' + enviar.toFixed(1) + ' s (' + kbs + ' kB/s, ' + quadrosNoEnvio + ' quadros junto), conferir ' +
        d.conferir_s.toFixed(1) + ' s · desde o disparo ' + verde.toFixed(1) + ' s');
      envia('/tempo', JSON.stringify({arquivo: d.arquivo, enviar_s: enviar, ate_verde_s: verde, kb_por_s: kbs,
        quadros_no_envio: quadrosNoEnvio}), {}, 5000).catch(() => {});
      if (d.aceito) { aceito = d; fotos[d.id] = mini; } else motivo = d.motivo;
    } catch (e) {
      passo('ERRO na tentativa ' + n + ': ' + e.name + ': ' + e.message);
      motivo = e.message;
      if (e.camera) await semImagens(e);
    }
  }
  enviando = false; ocupado = false; semQR = 0; seguidos = 0;
  estado = aceito ? 'recebido' : 'falhou';
  if (aceito) {
    cartoes.push({id: aceito.id, num: aceito.n, situacao: 'na fila', frase: ''});
    if (velho) {
      repetidos[aceito.id] = velho.num;
      anotaSessao('repetidos', JSON.stringify(repetidos));
      if (repetir === velho) repetir = null;
    }
    contador();
    mostraAviso();
    diz('Recebido: ' + aceito.n + 'º', 'Pode passar para o próximo');
    avisa();
  } else if (velho && repetir === velho) {          // repetindo: nada se perde; tenta até o prazo
    recusaRepetindo = motivo;
    armado = true; estado = 'procurando';
    diz('Mostre o ' + velho.num + 'º cartão de novo', 'Não deu: ' + motivo);
  } else {
    diz('Não recebi, aproxime', 'Tire o cartão da imagem e passe de novo');
    alarme('recusa', 'O ' + (velho ? velho.num : proximo()) + 'º cartão NÃO foi recebido (' + motivo + '). Passe de novo.');
  }
  pinta();
  confereRepeticao();
  if (pedido) { pedido = false; dispara('botao', null); }
}

function solta() { if (guardado) { guardado.bmp.close(); guardado = null; } }

async function olhaQuadro() {
  const t = performance.now();
  const bmp = await quadroDoVideo();                    // o quadro inteiro, na resolução máxima
  let usado = false;
  try {
    const e = Math.min(1, LADO_QUADRO / Math.max(bmp.width, bmp.height));
    const peq = tela(Math.round(bmp.width * e), Math.round(bmp.height * e));
    peq.getContext('2d').drawImage(bmp, 0, 0, peq.width, peq.height);
    const pequeno = await jpeg(peq, 0.8);
    if (enviando) return;
    olhando = new AbortController();
    if (ocupado) quadrosNoEnvio++;
    let d;
    try { d = await envia('/quadro', pequeno, {}, 5000, olhando.signal); }
    catch (e) { if (olhando.signal.aborted) return; throw e; }
    finally { olhando = null; }
    if (traco.width !== peq.width) { traco.width = peq.width; traco.height = peq.height; }
    if (d.previstas) { desenho = d; desenhoEm = performance.now(); }
    else if (desenho) desenho.cartao = false;
    const v = d.cartao ? 'cartão inteiro' : d.qr ? 'só o QR' : 'nada';
    if (v !== visto) { visto = v; passo('quadro ' + peq.width + 'x' + peq.height + ': ' + v + ' (' + d.ms + ' ms)'); }

    if (d.qr) semQR = 0; else if (!semQR) semQR = t;
    if (repetir) vistoRepetindo = d.cartao ? 'o cartão não parou quieto: segure firme' :
      d.qr ? 'falta um quadradinho preto: mostre os 4' : 'não achei o cartão na imagem';
    if (semQR && t - semQR >= SAIU_MS) {
      if (!armado) { armado = true; passo('cartão saiu'); }
      if (!ocupado) estado = 'procurando';
    }
    if (d.cartao || ocupado) achadoEm = t;
    $('botao').hidden = t - achadoEm < BOTAO_MS;
    seguidos = d.cartao && armado && !ocupado ? seguidos + 1 : 0;
    if (!seguidos) solta();
    if (!ocupado && armado) {
      estado = 'procurando';
      diz(repetir ? 'Mostre o ' + repetir.num + 'º cartão de novo' :
        d.cartao ? 'Cartão achado' : d.qr ? 'Falta um quadradinho' : 'Procurando o cartão',
          d.qr && !d.cartao ? 'mostre os 4 quadradinhos pretos' : '');
    }
    pinta();
    if (seguidos) {
      const novo = {bmp, marcas: d.marcas};
      if (seguidos >= SEGUIDOS) {                        // fica o mais nítido dos dois quadros
        const melhor = guardado && nitidez(guardado) > nitidez(novo) ? guardado : novo;
        if (melhor !== novo) guardado = null; else usado = true;
        solta();
        dispara('sozinho', melhor);
      } else { solta(); guardado = novo; usado = true; }
    }
  } finally {
    if (!usado) bmp.close();
  }
}

// o vídeo parou de andar? reabre a câmera
async function confereVideo() {
  if (video.currentTime !== ultimoTempo) { ultimoTempo = video.currentTime; paradoDesde = performance.now(); return; }
  if (performance.now() - paradoDesde > 3000 && document.visibilityState === 'visible') {
    passo('vídeo parado: reabrindo a câmera');
    paradoDesde = performance.now();
    await comTempo(abreCamera(), 8000, 'reabrir a câmera');
  }
}

async function laco() {
  for (;;) {
    const t = performance.now();
    try {
      await confereVideo();
      if (!enviando && t - ultimoEstado > 1000) perguntaFila();
      if (!Ligacao.ligado()) {
        if (!ocupado) { solta(); seguidos = 0; desenho = null; diz('Sem conexão', 'Espere ligar antes de passar o cartão.'); pinta(); }
      } else if (!enviando && video.readyState >= 2) await olhaQuadro();
    } catch (e) {
      passo('ERRO no quadro: ' + e.name + ': ' + e.message);
      if (performance.now() - achadoEm >= BOTAO_MS) $('botao').hidden = false;
      if (!ocupado) diz('Sem resposta do notebook', e.message);
      if (e.camera) { vistoRepetindo = 'a câmera não está respondendo'; await semImagens(e); }
      await espera(1000);
    }
    await espera(Math.max(30, (ocupado ? INTERVALO_LENDO_MS : INTERVALO_MS) - (performance.now() - t)));
  }
}

// o botão só aparece depois de uns segundos sem achar o cartão; visível, nunca é desligado
$('botao').onclick = () => {
  ligaAudio();
  passo('botão tocado' + (ocupado ? ' (ocupado: fica na fila)' : ''));
  if (ocupado) { pedido = true; $('extra').textContent = 'Já vou fotografar de novo'; }
  else dispara('botao', null);
};
if (q.get('clicar')) setInterval(() => $('botao').click(), 1000 * q.get('clicar'));   // só para os testes
// o navegador só deixa tocar som e vibrar depois de um toque na tela
$('comecar').onclick = () => { ligaAudio(); $('comecar').remove(); passo('tocou em começar'); };
if (q.get('auto')) $('comecar').remove();                                             // só para os testes

// o que sobrou sem resposta (a página foi fechada ou recarregada no meio): envia antes de continuar
async function enviaGuardados() {
  const sobras = await Guardados.todos();
  if (!sobras.length) return;
  ocupado = true; estado = 'enviando';
  for (const s of sobras) {
    const cab = {...s.cab};
    if (s.rodada !== Ligacao.rodada()) delete cab['X-Repete'];     // o número era de outra rodada
    passo('enviando a imagem guardada ' + s.id + (s.rodada === Ligacao.rodada() ? '' : ' (de outra rodada)'));
    diz('Enviando', 'o que tinha ficado sem chegar');
    try {
      const [d] = await entrega(s.imagem, cab);
      if (d.aceito) {
        if (cab['X-Repete']) { repetidos[d.id] = Number(cab['X-Repete']); anotaSessao('repetidos', JSON.stringify(repetidos)); }
        resultado('A imagem que tinha ficado sem chegar entrou como o ' + d.n + 'º cartão', true);
      } else alarme('recusa', 'Uma imagem que tinha ficado sem chegar foi recusada (' + d.motivo + '). Passe o cartão de novo.');
    } catch (e) { alarme('recusa', 'Uma imagem guardada NÃO foi aceita (' + e.message + '). Passe o cartão de novo.'); }
  }
  ocupado = false; estado = 'procurando';
}

mostraSom();
if (leSessao('travou')) { anotaSessao('travou', ''); $('comecar').textContent = 'A câmera travou. Toque para continuar'; }
passo('página aberta' + (navigator.serviceWorker && navigator.serviceWorker.controller ? ' (guardada no celular)' : ''));

let comecou = false;
async function comeca() {
  if (comecou) return;
  comecou = true;
  if (leSessao('rodada') !== Ligacao.rodada()) { anotaSessao('rodada', Ligacao.rodada()); anotaSessao('repetidos', '{}'); }
  repetidos = JSON.parse(leSessao('repetidos') || '{}');
  await enviaGuardados();
  try {
    await abreCamera();
  } catch (e) { passo('não abri a câmera: ' + e.name + ': ' + e.message); diz('Não abri a câmera', e.message); return; }
  try { await navigator.wakeLock.request('screen'); } catch (e) { passo('sem trava de tela: ' + e.message); }
  diz('Procurando o cartão');
  laco();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
});
if (navigator.serviceWorker) navigator.serviceWorker.register('sw.js').catch(e => passo('sem guardar a página: ' + e.message));
addEventListener('hashchange', () => location.reload());        // outro QR na mesma aba
diz('Ligando ao computador…', '');
Ligacao.inicia(comeca, passo);
