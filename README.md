# gabito-camera

Página de teste: liga o celular direto ao computador e manda uma foto.

- Abra somente pelo QR que o programa mostra no computador. Sem ele, a página não faz nada.
- Celular e computador precisam estar na mesma rede (Wi-Fi ou ponto de acesso do celular).
- A foto vai direto para o computador, por WebRTC. Não passa por este site nem por outro serviço.
- O que o computador informa (endereço na rede, porta, certificado e senha) vem depois do `#` do endereço, que o navegador não
  envia ao site. A senha muda cada vez que o programa é ligado.
- A página não usa bibliotecas, fontes nem imagens de outros sites, não usa cookies e não guarda nada no celular.

Arquivos: `index.html`, `estilo.css`, `app.js` e este `README.md`.
