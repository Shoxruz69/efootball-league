/**
 * Top 5 European Leagues + Global Clubs — 52 Club Catalog
 * Local logos stored in /assets/clubs/<id>.png
 */
const CLUB_LEAGUES = [
  'Premier League',
  'La Liga',
  'Serie A',
  'Bundesliga',
  'Ligue 1',
  'Primeira Liga',
  'Eredivisie',
  'Super Lig',
  'Saudi Pro League',
  'Brasileirao',
  'Primera Division',
  'MLS',
  'Scottish Premiership'
];

const CLUBS = [
  // La Liga (7)
  { id: 'real_madrid', name: 'Real Madrid', shortName: 'RMA', league: 'La Liga', country: 'Spain', espnId: 86, color: '#febe10', logo: '/assets/clubs/real_madrid.png' },
  { id: 'barcelona', name: 'Barcelona', shortName: 'BAR', league: 'La Liga', country: 'Spain', espnId: 83, color: '#a50044', logo: '/assets/clubs/barcelona.png' },
  { id: 'atletico_madrid', name: 'Atletico Madrid', shortName: 'ATM', league: 'La Liga', country: 'Spain', espnId: 1068, color: '#cb3524', logo: '/assets/clubs/atletico_madrid.png' },
  { id: 'athletic_bilbao', name: 'Athletic Bilbao', shortName: 'ATH', league: 'La Liga', country: 'Spain', espnId: 93, color: '#ee2523', logo: '/assets/clubs/athletic_bilbao.png' },
  { id: 'real_sociedad', name: 'Real Sociedad', shortName: 'RSO', league: 'La Liga', country: 'Spain', espnId: 89, color: '#0067b1', logo: '/assets/clubs/real_sociedad.png' },
  { id: 'villarreal', name: 'Villarreal', shortName: 'VIL', league: 'La Liga', country: 'Spain', espnId: 102, color: '#f5cc00', logo: '/assets/clubs/villarreal.png' },
  { id: 'sevilla', name: 'Sevilla', shortName: 'SEV', league: 'La Liga', country: 'Spain', espnId: 243, color: '#d40026', logo: '/assets/clubs/sevilla.png' },

  // Premier League (8)
  { id: 'man_city', name: 'Manchester City', shortName: 'MCI', league: 'Premier League', country: 'England', espnId: 382, color: '#6cabdd', logo: '/assets/clubs/man_city.png' },
  { id: 'arsenal', name: 'Arsenal', shortName: 'ARS', league: 'Premier League', country: 'England', espnId: 359, color: '#ef0107', logo: '/assets/clubs/arsenal.png' },
  { id: 'liverpool', name: 'Liverpool', shortName: 'LIV', league: 'Premier League', country: 'England', espnId: 364, color: '#c8102e', logo: '/assets/clubs/liverpool.png' },
  { id: 'chelsea', name: 'Chelsea', shortName: 'CHE', league: 'Premier League', country: 'England', espnId: 363, color: '#034694', logo: '/assets/clubs/chelsea.png' },
  { id: 'man_united', name: 'Manchester United', shortName: 'MUN', league: 'Premier League', country: 'England', espnId: 360, color: '#da291c', logo: '/assets/clubs/man_united.png' },
  { id: 'tottenham', name: 'Tottenham', shortName: 'TOT', league: 'Premier League', country: 'England', espnId: 367, color: '#3a558c', logo: '/assets/clubs/tottenham.png' },
  { id: 'newcastle', name: 'Newcastle United', shortName: 'NEW', league: 'Premier League', country: 'England', espnId: 361, color: '#707885', logo: '/assets/clubs/newcastle.png' },
  { id: 'aston_villa', name: 'Aston Villa', shortName: 'AVL', league: 'Premier League', country: 'England', espnId: 362, color: '#95bfe5', logo: '/assets/clubs/aston_villa.png' },

  // Serie A (7)
  { id: 'inter', name: 'Inter Milan', shortName: 'INT', league: 'Serie A', country: 'Italy', espnId: 110, color: '#0068a8', logo: '/assets/clubs/inter.png' },
  { id: 'ac_milan', name: 'AC Milan', shortName: 'ACM', league: 'Serie A', country: 'Italy', espnId: 103, color: '#fb090b', logo: '/assets/clubs/ac_milan.png' },
  { id: 'juventus', name: 'Juventus', shortName: 'JUV', league: 'Serie A', country: 'Italy', espnId: 111, color: '#cfd4dc', logo: '/assets/clubs/juventus.png' },
  { id: 'napoli', name: 'Napoli', shortName: 'NAP', league: 'Serie A', country: 'Italy', espnId: 114, color: '#12a0d7', logo: '/assets/clubs/napoli.png' },
  { id: 'roma', name: 'AS Roma', shortName: 'ROM', league: 'Serie A', country: 'Italy', espnId: 104, color: '#b5283a', logo: '/assets/clubs/roma.png' },
  { id: 'lazio', name: 'Lazio', shortName: 'LAZ', league: 'Serie A', country: 'Italy', espnId: 112, color: '#87d8f7', logo: '/assets/clubs/lazio.png' },
  { id: 'atalanta', name: 'Atalanta', shortName: 'ATA', league: 'Serie A', country: 'Italy', espnId: 105, color: '#1e71b8', logo: '/assets/clubs/atalanta.png' },

  // Bundesliga (6)
  { id: 'bayern', name: 'Bayern Munich', shortName: 'BAY', league: 'Bundesliga', country: 'Germany', espnId: 132, color: '#dc052d', logo: '/assets/clubs/bayern.png' },
  { id: 'dortmund', name: 'Borussia Dortmund', shortName: 'BVB', league: 'Bundesliga', country: 'Germany', espnId: 124, color: '#fde100', logo: '/assets/clubs/dortmund.png' },
  { id: 'leverkusen', name: 'Bayer Leverkusen', shortName: 'LEV', league: 'Bundesliga', country: 'Germany', espnId: 131, color: '#e32221', logo: '/assets/clubs/leverkusen.png' },
  { id: 'rb_leipzig', name: 'RB Leipzig', shortName: 'RBL', league: 'Bundesliga', country: 'Germany', espnId: 11420, color: '#dd0741', logo: '/assets/clubs/rb_leipzig.png' },
  { id: 'frankfurt', name: 'Eintracht Frankfurt', shortName: 'SGE', league: 'Bundesliga', country: 'Germany', espnId: 125, color: '#e1000f', logo: '/assets/clubs/frankfurt.png' },
  { id: 'stuttgart', name: 'VfB Stuttgart', shortName: 'VFB', league: 'Bundesliga', country: 'Germany', espnId: 134, color: '#e32219', logo: '/assets/clubs/stuttgart.png' },

  // Ligue 1 (5)
  { id: 'psg', name: 'PSG', shortName: 'PSG', league: 'Ligue 1', country: 'France', espnId: 160, color: '#0055a4', logo: '/assets/clubs/psg.png' },
  { id: 'marseille', name: 'Olympique Marseille', shortName: 'OM', league: 'Ligue 1', country: 'France', espnId: 176, color: '#2faee0', logo: '/assets/clubs/marseille.png' },
  { id: 'monaco', name: 'AS Monaco', shortName: 'MON', league: 'Ligue 1', country: 'France', espnId: 174, color: '#e51b22', logo: '/assets/clubs/monaco.png' },
  { id: 'lille', name: 'Lille', shortName: 'LIL', league: 'Ligue 1', country: 'France', espnId: 166, color: '#e01e13', logo: '/assets/clubs/lille.png' },
  { id: 'lyon', name: 'Olympique Lyon', shortName: 'OL', league: 'Ligue 1', country: 'France', espnId: 167, color: '#1b63c6', logo: '/assets/clubs/lyon.png' },

  // Primeira Liga (3)
  { id: 'benfica', name: 'Benfica', shortName: 'SLB', league: 'Primeira Liga', country: 'Portugal', espnId: 1929, color: '#e11d48', logo: '/assets/clubs/benfica.png' },
  { id: 'porto', name: 'FC Porto', shortName: 'POR', league: 'Primeira Liga', country: 'Portugal', espnId: 437, color: '#00529f', logo: '/assets/clubs/porto.png' },
  { id: 'sporting', name: 'Sporting CP', shortName: 'SCP', league: 'Primeira Liga', country: 'Portugal', espnId: 2250, color: '#008057', logo: '/assets/clubs/sporting.png' },

  // Eredivisie (3)
  { id: 'ajax', name: 'Ajax', shortName: 'AJA', league: 'Eredivisie', country: 'Netherlands', espnId: 139, color: '#d2122e', logo: '/assets/clubs/ajax.png' },
  { id: 'psv', name: 'PSV', shortName: 'PSV', league: 'Eredivisie', country: 'Netherlands', espnId: 148, color: '#ed1c24', logo: '/assets/clubs/psv.png' },
  { id: 'feyenoord', name: 'Feyenoord', shortName: 'FEY', league: 'Eredivisie', country: 'Netherlands', espnId: 142, color: '#e4002b', logo: '/assets/clubs/feyenoord.png' },

  // Super Lig (3)
  { id: 'gal', name: 'Galatasaray', shortName: 'GAL', league: 'Super Lig', country: 'Turkey', espnId: 432, color: '#fdb912', logo: '/assets/clubs/gal.png' },
  { id: 'fenerbahce', name: 'Fenerbahce', shortName: 'FEN', league: 'Super Lig', country: 'Turkey', espnId: 436, color: '#facc15', logo: '/assets/clubs/fenerbahce.png' },
  { id: 'besiktas', name: 'Besiktas', shortName: 'BJK', league: 'Super Lig', country: 'Turkey', espnId: 1895, color: '#9ca3af', logo: '/assets/clubs/besiktas.png' },

  // Saudi Pro League (3)
  { id: 'hil', name: 'Al Hilol', shortName: 'HIL', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: 929, color: '#0047ab', logo: '/assets/clubs/hil.png' },
  { id: 'al_nassr', name: 'Al-Nassr', shortName: 'NSR', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: 817, color: '#eab308', logo: '/assets/clubs/al_nassr.png' },
  { id: 'al_ittihad', name: 'Al-Ittihad', shortName: 'ITT', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: 2276, color: '#f59e0b', logo: '/assets/clubs/al_ittihad.png' },

  // Brasileirao (3)
  { id: 'san', name: 'Santos', shortName: 'SAN', league: 'Brasileirao', country: 'Brazil', espnId: null, color: '#d6dce5', logo: '/assets/clubs/san.png' },
  { id: 'flamengo', name: 'Flamengo', shortName: 'FLA', league: 'Brasileirao', country: 'Brazil', espnId: 819, color: '#c8102e', logo: '/assets/clubs/flamengo.png' },
  { id: 'palmeiras', name: 'Palmeiras', shortName: 'PAL', league: 'Brasileirao', country: 'Brazil', espnId: 2029, color: '#006437', logo: '/assets/clubs/palmeiras.png' },

  // Primera Division (2)
  { id: 'boca_juniors', name: 'Boca Juniors', shortName: 'BOC', league: 'Primera Division', country: 'Argentina', espnId: 5, color: '#0033a0', logo: '/assets/clubs/boca_juniors.png' },
  { id: 'river_plate', name: 'River Plate', shortName: 'RIV', league: 'Primera Division', country: 'Argentina', espnId: 16, color: '#e30613', logo: '/assets/clubs/river_plate.png' },

  // MLS (1)
  { id: 'inter_miami', name: 'Inter Miami', shortName: 'MIA', league: 'MLS', country: 'USA', espnId: 20232, color: '#f472b6', logo: '/assets/clubs/inter_miami.png' },

  // Scottish Premiership (1)
  { id: 'celtic', name: 'Celtic', shortName: 'CEL', league: 'Scottish Premiership', country: 'Scotland', espnId: 256, color: '#018749', logo: '/assets/clubs/celtic.png' }
];

const CLUB_MAP = new Map();
for (const c of CLUBS) {
  CLUB_MAP.set(c.id.toLowerCase(), c);
  if (c.shortName) {
    const sn = c.shortName.toLowerCase();
    if (!CLUB_MAP.has(sn)) CLUB_MAP.set(sn, c);
  }
}

function getClubById(clubId) {
  if (!clubId) return null;
  return CLUB_MAP.get(String(clubId).trim().toLowerCase()) || null;
}

function getClubByName(clubName) {
  if (!clubName) return null;
  const q = String(clubName).trim().toLowerCase();
  const aliases = {
    milan: 'ac_milan',
    inter: 'inter',
    monaco: 'monaco',
    'al hilal': 'hil',
    'al-hilal': 'hil',
    'al-hilol': 'hil'
  };
  if (aliases[q] && CLUB_MAP.has(aliases[q])) {
    return CLUB_MAP.get(aliases[q]);
  }
  return CLUBS.find(c =>
    c.name.toLowerCase() === q ||
    c.shortName.toLowerCase() === q ||
    c.id === q
  ) || null;
}

function resolveClub(clubId, clubName) {
  return getClubById(clubId) || getClubByName(clubName) || null;
}

module.exports = {
  CLUB_LEAGUES,
  CLUBS,
  CLUB_MAP,
  getClubById,
  getClubByName,
  resolveClub
};
