import pino from "pino"
import readline from 'readline'
import { Boom } from '@hapi/boom'
import { makeWASocket, DisconnectReason, useMultiFileAuthState, extractImageThumb, prepareWAMessageMedia, generateMessageID } from '@whiskeysockets/baileys'
import { TIPO_DA_MENSAGEM, BUTTON_TXT, BUTTON_URL, LEGENDA, CAMINHO_DA_IMAGEM, CAMINHO_DO_VIDEO } from './DADOS/PREFERENCIAS.js';
import fs from 'fs';
import axios from 'axios';
import path from "path";

const { GREEN, RESET, WHITE, BOLD } = {
    GREEN: '\x1b[32m',
    RESET: '\x1b[0m',
    WHITE: '\x1b[97m',
    BOLD: '\x1b[1m',
};

async function version() {
    const cu = await axios.get('https://web.whatsapp.com/sw.js')
    const match = cu.data.match(/client_revision\\":(\d+)/);
    const latestVersion = parseInt(match[1], 10);
    const versaokk = (latestVersion - 343558).toString();
    console.log(`${GREEN}[ OK ]${RESET} Baileys version: ${WHITE}${versaokk}${RESET} (latest: ${latestVersion})`);
    return versaokk
}

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

async function getRandomFile(folderPath, allowedExts) {
    const files = fs.readdirSync(folderPath).filter(file => allowedExts.includes(path.extname(file).toLowerCase()));
    if (!files.length) return
    return path.join(folderPath, files[Math.floor(Math.random() * files.length)]);
}

const getRandomImage = () => getRandomFile(CAMINHO_DA_IMAGEM, ['.jpg', '.jpeg', '.png']);
const getRandomVideo = () => getRandomFile(CAMINHO_DO_VIDEO, ['.mp4']);

async function gerarMensagem(tipo, texto, sock, participants) {
    let message = null;
    let thumbnail = new Uint8Array([]);
    const imagePath = await getRandomImage();
    const videoPath = await getRandomVideo();

    if ([1, 2].includes(tipo)) {
        const thumb = await extractImageThumb(imagePath);
        thumbnail = thumb.buffer;
    }
    let header = { hasMediaAttachment: false };

    switch (tipo) {
        case 1: {
            const img = await prepareWAMessageMedia({ image: { url: imagePath } }, { upload: sock?.waUploadToServer });
            header = { hasMediaAttachment: true, ...img };
            message = img.message;
            if (message?.imageMessage) message.imageMessage.jpegThumbnail = thumbnail;
            break;
        }
        case 2: {
            const vid = await prepareWAMessageMedia({ video: { url: videoPath } }, { upload: sock?.waUploadToServer });
            header = { hasMediaAttachment: true, ...vid }
            message = vid.message;
            break;
        }
        case 3: {
            header = { hasMediaAttachment: false };
            break;
        }
    }

    const buttons = [];
    if (BUTTON_TXT && BUTTON_URL && /^https?:\/\//i.test(String(BUTTON_URL))) {
        buttons.push({
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({ display_text: String(BUTTON_TXT), url: String(BUTTON_URL) })
        });
    }
    const nativeFlowMessage = buttons.length ? { buttons } : { buttons: [{}] };
    message = {
        interactiveMessage: {
            body: { text: !LEGENDA.trim() ? "ㅤ" : LEGENDA },
            header,
            nativeFlowMessage,
            "contextInfo": {
                "nonJidMentions": 1,
            }
        }
    }
    return message;
}

function pergunta(prompt) {
    return new Promise((resolve) => rl.question(prompt, (ans) => resolve(ans.trim())));
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function limparConsole() {
    console.clear();
}

async function mostrarMenu() {
    console.log(`  ${GREEN}[ 1 ]${RESET}  ${WHITE}Sair de todos os grupos (ABERTOS)${RESET}`);
    console.log(`  ${GREEN}[ 2 ]${RESET}  ${WHITE}Enviar mensagens nos grupos${RESET}`);
    return pergunta(`${WHITE}  Seleciona a opção: ${RESET}`);
}

async function sairDeTodosGrupos(sock) {
    console.log(`\n${GREEN}[ .. ]${RESET} ${WHITE}Buscando grupos abertos...${RESET}`);
    const dataresult = await sock.groupFetchAllParticipating(false);
    const groupEntries = Object.entries(dataresult || {});
    const grupos = groupEntries.map(([id, group]) => {
        const base = { id, name: group.subject || id.split('@')[0] };
        base.participants = (group.participants || []).filter(p => p);
        return base;
    });
    if (!grupos.length) {
        console.log(`${WHITE}[ -- ] Nenhum grupo aberto encontrado.${RESET}`);
        await sleep(2000)
        return;
    }
    for (let i = 0; i < grupos.length; i++) {
        console.log(`${GREEN}[ >> ]${RESET} ${WHITE}${grupos[i].name}${RESET} | ${grupos[i].id} | ${WHITE}${grupos[i].participants.length} membros${RESET}`);
        await sock.groupLeave(grupos[i].id);
        await sock.chatModify({
            delete: true,
            lastMessages: [
                {
                    key: {
                        remoteJid: grupos[i].id,
                        fromMe: true,
                        id: generateMessageID(),
                        participant: sock?.user.id.split(':')[0] + '@s.whatsapp.net',
                    },
                    messageTimestamp: Date.now(),
                }
            ]
        }, grupos[i].id)
        await sleep(520)
    }
    console.log(`\n${GREEN}[ OK ]${RESET} ${WHITE}Saiu de ${grupos.length} grupo(s) com sucesso.${RESET}`);
    await sleep(3000)
}

async function enviarMensagens(sock) {
    console.log(`\n${GREEN}[ .. ]${RESET} ${WHITE}Buscando grupos fechados...${RESET}`);
    const myLid = sock.user.lid.split(':')[0] + '@lid';
    const dataresult = await sock.groupFetchAllParticipating(true);
    const groupEntries = Object.entries(dataresult || {});
    const groups = groupEntries.map(([id, group]) => {
        const base = { id, name: group.subject || id.split('@')[0] };
        base.participants = (group.participants || []).filter(p => p && p.id !== myLid);
        return base;
    });
    if (!groups.length) {
        console.log(`${WHITE}[ -- ] Nenhum grupo fechado encontrado.${RESET}`);
        return;
    }
    while (true) {
        console.log(`\n${GREEN}[ .. ]${RESET} ${WHITE}Iniciando envio em ${groups.length} grupo(s), com delay de 4 segundos...${RESET}`);
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            console.log(`\n${GREEN}[ >> ]${RESET} ${WHITE}Enviando (${i + 1}/${groups.length}) para: ${group.name}${RESET} | ${group.participants.length} membros`);
            try {
                const cu = await gerarMensagem(TIPO_DA_MENSAGEM, BUTTON_TXT, sock, group.participants);
                await sock.sendMessageMembers(group.id, cu, {
                    additionalNodes: [{
                        tag: 'meta',
                        attrs: { tag_reason: 'user_update', appdata: 'member_tag' },
                    }]
                });
                console.log(`${GREEN}[ OK ]${RESET} ${WHITE}Mensagem enviada para: ${group.name}${RESET}`);
            } catch (e) {
                console.log(`${WHITE}[ -- ] Falha ao enviar para ${group.name}: ${e?.message || e}${RESET}`);
            }
            if (i < groups.length - 1) {
                await sleep(4000);
            }
        }
        console.log(`\n${GREEN}[ OK ]${RESET} ${WHITE}Envio finalizado em todos os grupos.${RESET}`);
        const repetir = await pergunta(`${WHITE}  Enviar novamente para todos os grupos? (s/n): ${RESET}`);
        if (repetir.toLowerCase() !== 's') {
            break;
        }
    }
}

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState("session");

    const sock = makeWASocket({
        version: [2, 3000, await version()],
        logger: pino({ level: "silent" }),
        printQRInTerminal: false,
        auth: state,
        emitOwnEvents: true,
        markOnlineOnConnect: false,
    });

    if (!sock.authState.creds.registered) {
        rl.question(`${WHITE}Digite seu número (+55 12 99999-9999): ${RESET}`, async (phoneInput) => {
            const phoneNumber = phoneInput.replace(/\D/g, '');
            const code = await sock.requestPairingCode(phoneNumber, "BBBBBBBB", 32);
            console.log(`${GREEN}[ OK ]${RESET} ${WHITE}Código de pareamento: ${BOLD}${code}${RESET}`);
        });
    }

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'connecting') {
        } else if (connection === 'open') {
            try {
                while (true) {
                    limparConsole();
                    console.log(`\n${GREEN}[ OK ]${RESET} ${WHITE}Conectado com sucesso.${RESET}`);
                    const opcao = await mostrarMenu();
                    if (opcao === '1') {
                        await sairDeTodosGrupos(sock);
                    } else if (opcao === '2') {
                        await enviarMensagens(sock);
                    } else {
                        console.log(`${WHITE}[ -- ] Opção inválida. Escolha 1 ou 2.${RESET}`);
                    }
                }
            } catch (e) {
                console.log(e);
            }
        } else if (connection === 'close') {
            const reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
            console.log(`${WHITE}[ -- ] Reconectando... (código: ${reason})${RESET}`);

            if (reason === DisconnectReason.loggedOut) {
                sock.ws.close();
            } else if ([
                DisconnectReason.connectionClosed,
                DisconnectReason.connectionLost,
                DisconnectReason.timedOut,
                DisconnectReason.multideviceMismatch,
                DisconnectReason.restartRequired,
                DisconnectReason.connectionReplaced
            ].includes(reason)) {
                connectToWhatsApp();
            }
        }
    });

    sock.ev.on('creds.update', saveCreds);
}

connectToWhatsApp();
