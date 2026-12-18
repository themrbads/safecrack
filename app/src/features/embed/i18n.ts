// The widget's words in four languages. Brand words (vault, pot, call, ticket) stay as the
// product names them; "Safecrack" and "play-USDC" are never translated.
import type { EmbedLang } from "@safecrack/shared/embed";

export interface Words {
  open: string;
  locked: string;
  settled: string;
  void: string;
  pot: string;
  tickets: (n: number) => string;
  each: string;
  locksIn: string;
  lockedNote: string;
  endedNote: string;
  voidNote: string;
  calls: string;
  yes: string;
  hit: string;
  missed: string;
  winners: (n: number) => string;
  noWinners: string;
  crowdWait: string;
  play: string;
  devnet: string;
  tournament: string;
  players: (n: number) => string;
  loading: string;
  empty: string;
  notFound: string;
  error: string;
  offline: string;
  slow: string;
  retry: string;
  paused: string;
  resume: string;
  title: string;
}

const en: Words = {
  open: "Open",
  locked: "Locked",
  settled: "Settled",
  void: "Refunded",
  pot: "Pot",
  tickets: (n) => `${n} ${n === 1 ? "ticket" : "tickets"}`,
  each: "each",
  locksIn: "Locks in",
  lockedNote: "Locked, waiting for the result",
  endedNote: "Settled",
  voidNote: "Nobody could be paid, tickets refunded",
  calls: "Five calls",
  yes: "YES",
  hit: "Right",
  missed: "Wrong",
  winners: (n) => `${n} ${n === 1 ? "ticket" : "tickets"} got all five`,
  noWinners: "Nobody got all five, the pot rolls over",
  crowdWait: "Crowd split shows from 5 tickets",
  play: "Play on Safecrack",
  devnet: "Play money on Solana devnet",
  tournament: "Tournament",
  players: (n) => `${n} ${n === 1 ? "player" : "players"}`,
  loading: "Loading the vault",
  empty: "No vault is open yet. Check back in a minute.",
  notFound: "That vault does not exist.",
  error: "Cannot reach Safecrack right now. Trying again.",
  offline: "You are offline. The vault updates when you are back.",
  slow: "Too many requests from here. Waiting a moment.",
  retry: "Try now",
  paused: "Paused to save bandwidth.",
  resume: "Resume",
  title: "Safecrack vault",
};

const es: Words = {
  ...en,
  open: "Abierta",
  locked: "Cerrada",
  settled: "Resuelta",
  void: "Reembolsada",
  pot: "Bote",
  tickets: (n) => `${n} ${n === 1 ? "boleto" : "boletos"}`,
  each: "cada uno",
  locksIn: "Cierra en",
  lockedNote: "Cerrada, esperando el resultado",
  endedNote: "Resuelta",
  voidNote: "Nadie pudo cobrar, boletos reembolsados",
  calls: "Cinco pronósticos",
  yes: "SÍ",
  hit: "Acertado",
  missed: "Fallado",
  winners: (n) => `${n} ${n === 1 ? "boleto acertó" : "boletos acertaron"} los cinco`,
  noWinners: "Nadie acertó los cinco, el bote sigue",
  crowdWait: "La división del público aparece desde 5 boletos",
  play: "Jugar en Safecrack",
  devnet: "Dinero de juego en Solana devnet",
  tournament: "Torneo",
  players: (n) => `${n} ${n === 1 ? "jugador" : "jugadores"}`,
  loading: "Cargando la bóveda",
  empty: "Aún no hay bóveda abierta. Vuelve en un minuto.",
  notFound: "Esa bóveda no existe.",
  error: "No se puede conectar con Safecrack. Reintentando.",
  offline: "Sin conexión. Se actualizará al volver.",
  slow: "Demasiadas solicitudes desde aquí. Esperando un momento.",
  retry: "Reintentar",
  paused: "En pausa para ahorrar datos.",
  resume: "Reanudar",
  title: "Bóveda de Safecrack",
};

const fr: Words = {
  ...en,
  open: "Ouvert",
  locked: "Verrouillé",
  settled: "Réglé",
  void: "Remboursé",
  pot: "Cagnotte",
  tickets: (n) => `${n} ${n === 1 ? "ticket" : "tickets"}`,
  each: "chacun",
  locksIn: "Verrouillage dans",
  lockedNote: "Verrouillé, résultat en attente",
  endedNote: "Réglé",
  voidNote: "Personne n'a pu être payé, tickets remboursés",
  calls: "Cinq pronostics",
  yes: "OUI",
  hit: "Juste",
  missed: "Raté",
  winners: (n) => `${n} ${n === 1 ? "ticket a" : "tickets ont"} les cinq bons`,
  noWinners: "Personne n'a les cinq, la cagnotte est reportée",
  crowdWait: "La répartition apparaît dès 5 tickets",
  play: "Jouer sur Safecrack",
  devnet: "Argent fictif sur Solana devnet",
  tournament: "Tournoi",
  players: (n) => `${n} ${n === 1 ? "joueur" : "joueurs"}`,
  loading: "Chargement du coffre",
  empty: "Aucun coffre ouvert pour l'instant. Revenez dans une minute.",
  notFound: "Ce coffre n'existe pas.",
  error: "Impossible de joindre Safecrack. Nouvel essai.",
  offline: "Vous êtes hors ligne. Mise à jour au retour.",
  slow: "Trop de requêtes d'ici. Patientez un instant.",
  retry: "Réessayer",
  paused: "En pause pour économiser des données.",
  resume: "Reprendre",
  title: "Coffre Safecrack",
};

const pt: Words = {
  ...en,
  open: "Aberto",
  locked: "Fechado",
  settled: "Resolvido",
  void: "Reembolsado",
  pot: "Prêmio",
  tickets: (n) => `${n} ${n === 1 ? "bilhete" : "bilhetes"}`,
  each: "cada",
  locksIn: "Fecha em",
  lockedNote: "Fechado, aguardando o resultado",
  endedNote: "Resolvido",
  voidNote: "Ninguém pôde receber, bilhetes reembolsados",
  calls: "Cinco palpites",
  yes: "SIM",
  hit: "Certo",
  missed: "Errado",
  winners: (n) => `${n} ${n === 1 ? "bilhete acertou" : "bilhetes acertaram"} os cinco`,
  noWinners: "Ninguém acertou os cinco, o prêmio acumula",
  crowdWait: "A divisão do público aparece a partir de 5 bilhetes",
  play: "Jogar no Safecrack",
  devnet: "Dinheiro de jogo na Solana devnet",
  tournament: "Torneio",
  players: (n) => `${n} ${n === 1 ? "jogador" : "jogadores"}`,
  loading: "Carregando o cofre",
  empty: "Nenhum cofre aberto ainda. Volte em um minuto.",
  notFound: "Esse cofre não existe.",
  error: "Não foi possível falar com o Safecrack. Tentando de novo.",
  offline: "Você está offline. Atualiza quando voltar.",
  slow: "Muitas solicitações daqui. Aguarde um momento.",
  retry: "Tentar agora",
  paused: "Em pausa para poupar dados.",
  resume: "Retomar",
  title: "Cofre Safecrack",
};

export const WORDS: Record<EmbedLang, Words> = { en, es, fr, pt };
