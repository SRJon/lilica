// Exporta a web para `app/dist`, um export por vez.
// Quem esperou a trava reaproveita o export que terminou, quando nada mudou desde o início dele.

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { setTimeout as esperar } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('..', import.meta.url));
const PASTA = join(APP, '.expo');
const TRAVA = join(PASTA, 'telas-export.trava');
const RETOMADA = `${TRAVA}.retomada`;
const ULTIMO = join(PASTA, 'telas-export.json');
const CLI = join(APP, 'node_modules', 'expo', 'bin', 'cli');
const FORA_DO_EXPORT = new Set(['node_modules', 'dist', '.expo', 'simulado', 'expo-env.d.ts']);
const INTERVALO_MS = 500;
// Tempo para quem criou a trava gravar o próprio pid nela.
const CARENCIA_MS = 5000;

function lerJson(caminho) {
  try {
    return JSON.parse(readFileSync(caminho, 'utf8'));
  } catch {
    return null;
  }
}

/** Cria o arquivo só se ele não existe. Devolve se este processo o criou. */
function criarSozinho(caminho) {
  try {
    writeFileSync(caminho, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
    return true;
  } catch (erro) {
    if (erro.code === 'EEXIST') return false;
    throw erro;
  }
}

function processoVivo(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (erro) {
    return erro.code === 'EPERM';
  }
}

function abandonada(caminho) {
  const dono = lerJson(caminho);
  if (Number.isInteger(dono?.pid)) return !processoVivo(dono.pid);
  const criada = statSync(caminho, { throwIfNoEntry: false })?.mtimeMs;
  return criada !== undefined && Date.now() - criada > CARENCIA_MS;
}

/**
 * Apaga a trava de processo morto. A segunda trava impede que dois processos a retomem juntos e um
 * apague a trava nova do outro.
 */
function retomar() {
  if (!criarSozinho(RETOMADA)) {
    if (abandonada(RETOMADA)) rmSync(RETOMADA, { force: true });
    return;
  }
  try {
    if (abandonada(TRAVA)) rmSync(TRAVA, { force: true });
  } finally {
    rmSync(RETOMADA, { force: true });
  }
}

/** Espera a trava. Devolve se outro export estava em curso. */
async function pegarTrava() {
  let esperou = false;
  while (!criarSozinho(TRAVA)) {
    if (abandonada(TRAVA)) {
      retomar();
      continue;
    }
    if (!esperou) console.log('Outro export em curso. Aguardando.');
    esperou = true;
    await esperar(INTERVALO_MS);
  }
  return esperou;
}

/** Algum arquivo ou pasta de `caminho` mudou a partir de `desde`. */
function mudou(caminho, desde) {
  const estado = statSync(caminho, { throwIfNoEntry: false });
  if (!estado) return true;
  if (estado.mtimeMs >= desde) return true;
  return estado.isDirectory() && readdirSync(caminho).some((nome) => mudou(join(caminho, nome), desde));
}

function podeReaproveitar() {
  const ultimo = lerJson(ULTIMO);
  if (!Number.isFinite(ultimo?.inicio) || !existsSync(join(APP, 'dist', 'index.html'))) return false;
  return !readdirSync(APP)
    .filter((nome) => !FORA_DO_EXPORT.has(nome))
    .some((nome) => mudou(join(APP, nome), ultimo.inicio));
}

function exportar() {
  const argumentos = ['export', '-p', 'web', '--output-dir', 'dist', '--max-workers', '2'];
  const filho = spawn(process.execPath, [CLI, ...argumentos], { cwd: APP, stdio: 'inherit' });
  const repassar = (sinal) => filho.kill(sinal);
  process.on('SIGINT', repassar);
  process.on('SIGTERM', repassar);
  return new Promise((resolver, rejeitar) => {
    filho.on('error', rejeitar);
    filho.on('exit', (codigo, sinal) => resolver(codigo ?? 128 + constants.signals[sinal]));
  });
}

async function atualizar() {
  mkdirSync(PASTA, { recursive: true });
  const esperou = await pegarTrava();
  try {
    if (esperou && podeReaproveitar()) {
      console.log('Export reaproveitado: nada mudou desde o início dele.');
      return 0;
    }
    rmSync(ULTIMO, { force: true });
    const inicio = Date.now();
    const codigo = await exportar();
    if (codigo === 0) writeFileSync(ULTIMO, JSON.stringify({ inicio }));
    return codigo;
  } finally {
    rmSync(TRAVA, { force: true });
  }
}

process.exitCode = await atualizar();
