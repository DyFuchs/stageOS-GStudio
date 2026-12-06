# STAGE//OS v1.1.0 — Gestão de Eventos (Electron)

## Instalação rápida no Windows (1 clique)
1. Extraia o ZIP.
2. Dê duplo clique em **`INSTALAR_E_ABRIR.bat`** (instala dependências, baixa o Electron, cria um atalho **STAGE OS** na Área de Trabalho e abre o app sem janela preta).
3. Para gerar o instalador standalone **`.exe`** (para enviar a qualquer pessoa sem precisar de Node.js), dê duplo clique em **`GERAR_INSTALADOR_EXE.bat`** (saída em `dist/`).

## Como testar colaboração em tempo real no mesmo PC
1. Clique no botão **`⧉ Testar Collab`** no canto superior direito.
2. Uma 2ª janela abrirá automaticamente como um colaborador distinto (cor e nome próprios).
3. Clique em campos, tarefas, botões ou selecione textos em uma janela e veja o highlight estilo Google Sheets aparecer ao vivo na outra.

## Como conectar com outra pessoa na rede ou internet
1. Em **Configurações → Perfil, Login & Colaboração**, uma pessoa clica em **`▶ Hospedar Sala (Este PC)`**.
2. Os demais participantes colocam o endereço WebSocket exibido (`ws://IP:8787`), o mesmo **Nome da Sala**, e clicam em **`⚡ Entrar na Sala`**.
