# gabito-camera

Página de teste: usa a câmera do celular e manda as imagens direto ao computador.

- Abra somente pelo QR que o programa mostra no computador. Sem ele, a página não faz nada.
- Celular e computador precisam estar na mesma rede (Wi-Fi ou ponto de acesso do celular).
- As imagens vão direto para o computador, por WebRTC. Não passam por este site nem por outro serviço.
- O que o computador informa (endereço na rede, porta, certificado e senha) vem depois do `#` do endereço, que o navegador não
  envia ao site. A senha muda cada vez que o programa é ligado e quando o computador troca de rede.
- A página não usa bibliotecas, fontes nem imagens de outros sites e não usa cookies. No celular ficam a própria página (para
  abrir sem internet), a escolha do som e, só até o computador confirmar que recebeu, as imagens ainda não entregues.

Arquivos: `index.html`, `estilo.css`, `ligacao.js`, `app.js`, `sw.js` e este `README.md`.
