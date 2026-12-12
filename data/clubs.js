/**
 * EFOOTBALL SUPERLIGA — 98 Club Global Catalog
 * - 16 Uzbekistan Superliga (2026) clubs
 * - 32 Top-5 European core clubs
 * - 50 World & European clubs
 * All official HD logos stored locally in /assets/clubs/<id>.png
 */

const CLUB_CATEGORIES = [
  "O'zbekiston",
  'Angliya',
  'Ispaniya',
  'Italiya',
  'Germaniya',
  'Fransiya',
  'Portugaliya/NL',
  'Turkiya',
  'Saudiya',
  'Amerika',
  'Boshqa'
];

const CLUB_LEAGUES = [
  "O'zbekiston Superligasi",
  'Premier League',
  'La Liga',
  'Serie A',
  'Bundesliga',
  'Ligue 1',
  'Primeira Liga',
  'Eredivisie',
  'Super Lig',
  'Saudi Pro League',
  'Qatar Stars League',
  'Brasileirao',
  'Primera Division',
  'MLS',
  'Scottish Premiership',
  'Boshqa Yevropa'
];

const CLUBS = [
  // =========================================================================
  // 1. O'ZBEKISTON SUPERLIGASI (2026 — 16 clubs)
  // =========================================================================
  { id: 'neftchi', name: 'Neftchi', city: "Farg'ona", shortName: 'NEF', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#16a34a', logo: '/assets/clubs/neftchi.png' },
  { id: 'paxtakor', name: 'Paxtakor', city: 'Toshkent', shortName: 'PAX', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#eab308', logo: '/assets/clubs/paxtakor.png' },
  { id: 'navbahor', name: 'Navbahor', city: 'Namangan', shortName: 'NAV', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#dc2626', logo: '/assets/clubs/navbahor.png' },
  { id: 'nasaf', name: 'Nasaf', city: 'Qarshi', shortName: 'NAS', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#2563eb', logo: '/assets/clubs/nasaf.png' },
  { id: 'lokomotiv_uz', name: 'Lokomotiv', city: 'Toshkent', shortName: 'LOK', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: 17325, color: '#15803d', logo: '/assets/clubs/lokomotiv_uz.png' },
  { id: 'okmk', name: 'OKMK', city: 'Olmaliq', shortName: 'OKM', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#ca8a04', logo: '/assets/clubs/okmk.png' },
  { id: 'buxoro', name: 'Buxoro', city: 'Buxoro', shortName: 'BUX', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#1d4ed8', logo: '/assets/clubs/buxoro.png' },
  { id: 'qizilqum', name: 'Qizilqum', city: 'Navoiy', shortName: 'QIZ', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#b91c1c', logo: '/assets/clubs/qizilqum.png' },
  { id: 'dinamo_uz', name: 'Dinamo', city: 'Samarqand', shortName: 'DIN', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#0284c7', logo: '/assets/clubs/dinamo_uz.png' },
  { id: 'sogdiyona', name: "So'g'diyona", city: 'Jizzax', shortName: 'SOG', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#1e40af', logo: '/assets/clubs/sogdiyona.png' },
  { id: 'andijon', name: 'Andijon', city: 'Andijon', shortName: 'AND', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#dc2626', logo: '/assets/clubs/andijon.png' },
  { id: 'surxon', name: 'Surxon', city: 'Termiz', shortName: 'SUR', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#d97706', logo: '/assets/clubs/surxon.png' },
  { id: 'xorazm', name: 'Xorazm', city: 'Urganch', shortName: 'XOR', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#0369a1', logo: '/assets/clubs/xorazm.png' },
  { id: 'bunyodkor', name: 'Bunyodkor', city: 'Toshkent', shortName: 'BUN', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#1d4ed8', logo: '/assets/clubs/bunyodkor.png' },
  { id: 'qoqon_1912', name: "Qo'qon-1912", city: "Qo'qon", shortName: 'QOQ', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#15803d', logo: '/assets/clubs/qoqon_1912.png' },
  { id: 'mashal', name: "Mash'al", city: 'Muborak', shortName: 'MAS', category: "O'zbekiston", league: "O'zbekiston Superligasi", country: 'Uzbekistan', espnId: null, color: '#2563eb', logo: '/assets/clubs/mashal.png' },

  // =========================================================================
  // 2. ISPANIYA — LA LIGA (11 clubs: 6 core + 5 new)
  // =========================================================================
  { id: 'real_madrid', name: 'Real Madrid', shortName: 'RMA', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 86, color: '#febe10', logo: '/assets/clubs/real_madrid.png' },
  { id: 'barcelona', name: 'Barcelona', shortName: 'BAR', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 83, color: '#a50044', logo: '/assets/clubs/barcelona.png' },
  { id: 'atletico_madrid', name: 'Atletico Madrid', shortName: 'ATM', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 1068, color: '#cb3524', logo: '/assets/clubs/atletico_madrid.png' },
  { id: 'athletic_bilbao', name: 'Athletic Bilbao', shortName: 'ATH', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 93, color: '#ee2523', logo: '/assets/clubs/athletic_bilbao.png' },
  { id: 'real_sociedad', name: 'Real Sociedad', shortName: 'RSO', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 89, color: '#0067b1', logo: '/assets/clubs/real_sociedad.png' },
  { id: 'villarreal', name: 'Villarreal', shortName: 'VIL', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 102, color: '#f5cc00', logo: '/assets/clubs/villarreal.png' },
  { id: 'sevilla', name: 'Sevilla', shortName: 'SEV', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 243, color: '#d40026', logo: '/assets/clubs/sevilla.png' },
  { id: 'real_betis', name: 'Real Betis', shortName: 'BET', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 244, color: '#00954c', logo: '/assets/clubs/real_betis.png' },
  { id: 'valencia', name: 'Valencia', shortName: 'VAL', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 94, color: '#f97316', logo: '/assets/clubs/valencia.png' },
  { id: 'girona', name: 'Girona', shortName: 'GIR', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 9812, color: '#d81920', logo: '/assets/clubs/girona.png' },
  { id: 'celta_vigo', name: 'Celta Vigo', shortName: 'CLV', category: 'Ispaniya', league: 'La Liga', country: 'Spain', espnId: 85, color: '#6ec4e8', logo: '/assets/clubs/celta_vigo.png' },

  // =========================================================================
  // 3. ANGLIYA — PREMIER LEAGUE (14 clubs: 8 core + 6 new)
  // =========================================================================
  { id: 'man_city', name: 'Manchester City', shortName: 'MCI', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 382, color: '#6cabdd', logo: '/assets/clubs/man_city.png' },
  { id: 'arsenal', name: 'Arsenal', shortName: 'ARS', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 359, color: '#ef0107', logo: '/assets/clubs/arsenal.png' },
  { id: 'liverpool', name: 'Liverpool', shortName: 'LIV', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 364, color: '#c8102e', logo: '/assets/clubs/liverpool.png' },
  { id: 'chelsea', name: 'Chelsea', shortName: 'CHE', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 363, color: '#034694', logo: '/assets/clubs/chelsea.png' },
  { id: 'man_united', name: 'Manchester United', shortName: 'MUN', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 360, color: '#da291c', logo: '/assets/clubs/man_united.png' },
  { id: 'tottenham', name: 'Tottenham', shortName: 'TOT', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 367, color: '#3a558c', logo: '/assets/clubs/tottenham.png' },
  { id: 'newcastle', name: 'Newcastle United', shortName: 'NEW', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 361, color: '#707885', logo: '/assets/clubs/newcastle.png' },
  { id: 'aston_villa', name: 'Aston Villa', shortName: 'AVL', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 362, color: '#95bfe5', logo: '/assets/clubs/aston_villa.png' },
  { id: 'west_ham', name: 'West Ham United', shortName: 'WHU', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 371, color: '#7a263a', logo: '/assets/clubs/west_ham.png' },
  { id: 'brighton', name: 'Brighton', shortName: 'BHA', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 331, color: '#0057b8', logo: '/assets/clubs/brighton.png' },
  { id: 'everton', name: 'Everton', shortName: 'EVE', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 368, color: '#003399', logo: '/assets/clubs/everton.png' },
  { id: 'nottingham_forest', name: 'Nottingham Forest', shortName: 'NFO', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 393, color: '#dd0000', logo: '/assets/clubs/nottingham_forest.png' },
  { id: 'crystal_palace', name: 'Crystal Palace', shortName: 'CRY', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 384, color: '#1b458f', logo: '/assets/clubs/crystal_palace.png' },
  { id: 'fulham', name: 'Fulham', shortName: 'FUL', category: 'Angliya', league: 'Premier League', country: 'England', espnId: 370, color: '#94a3b8', logo: '/assets/clubs/fulham.png' },

  // =========================================================================
  // 4. ITALIYA — SERIE A (11 clubs: 7 core + 4 new)
  // =========================================================================
  { id: 'inter', name: 'Inter Milan', shortName: 'INT', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 110, color: '#0068a8', logo: '/assets/clubs/inter.png' },
  { id: 'ac_milan', name: 'AC Milan', shortName: 'ACM', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 103, color: '#fb090b', logo: '/assets/clubs/ac_milan.png' },
  { id: 'juventus', name: 'Juventus', shortName: 'JUV', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 111, color: '#cfd4dc', logo: '/assets/clubs/juventus.png' },
  { id: 'napoli', name: 'Napoli', shortName: 'NAP', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 114, color: '#12a0d7', logo: '/assets/clubs/napoli.png' },
  { id: 'roma', name: 'AS Roma', shortName: 'ROM', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 104, color: '#b5283a', logo: '/assets/clubs/roma.png' },
  { id: 'lazio', name: 'Lazio', shortName: 'LAZ', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 112, color: '#87d8f7', logo: '/assets/clubs/lazio.png' },
  { id: 'atalanta', name: 'Atalanta', shortName: 'ATA', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 105, color: '#1e71b8', logo: '/assets/clubs/atalanta.png' },
  { id: 'fiorentina', name: 'Fiorentina', shortName: 'FIO', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 109, color: '#5b3fa3', logo: '/assets/clubs/fiorentina.png' },
  { id: 'bologna', name: 'Bologna', shortName: 'BOL', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 107, color: '#9f1d28', logo: '/assets/clubs/bologna.png' },
  { id: 'torino', name: 'Torino', shortName: 'TOR', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 239, color: '#8a1e2e', logo: '/assets/clubs/torino.png' },
  { id: 'como', name: 'Como', shortName: 'COM', category: 'Italiya', league: 'Serie A', country: 'Italy', espnId: 2572, color: '#00529f', logo: '/assets/clubs/como.png' },

  // =========================================================================
  // 5. GERMANIYA — BUNDESLIGA (9 clubs: 6 core + 3 new)
  // =========================================================================
  { id: 'bayern', name: 'Bayern Munich', shortName: 'BAY', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 132, color: '#dc052d', logo: '/assets/clubs/bayern.png' },
  { id: 'dortmund', name: 'Borussia Dortmund', shortName: 'BVB', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 124, color: '#fde100', logo: '/assets/clubs/dortmund.png' },
  { id: 'leverkusen', name: 'Bayer Leverkusen', shortName: 'LEV', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 131, color: '#e32221', logo: '/assets/clubs/leverkusen.png' },
  { id: 'rb_leipzig', name: 'RB Leipzig', shortName: 'RBL', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 11420, color: '#dd0741', logo: '/assets/clubs/rb_leipzig.png' },
  { id: 'frankfurt', name: 'Eintracht Frankfurt', shortName: 'SGE', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 125, color: '#e1000f', logo: '/assets/clubs/frankfurt.png' },
  { id: 'stuttgart', name: 'VfB Stuttgart', shortName: 'VFB', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 134, color: '#e32219', logo: '/assets/clubs/stuttgart.png' },
  { id: 'monchengladbach', name: 'Borussia Monchengladbach', shortName: 'BMG', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 268, color: '#16a34a', logo: '/assets/clubs/monchengladbach.png' },
  { id: 'wolfsburg', name: 'Wolfsburg', shortName: 'WOB', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 138, color: '#65b32e', logo: '/assets/clubs/wolfsburg.png' },
  { id: 'freiburg', name: 'Freiburg', shortName: 'SCF', category: 'Germaniya', league: 'Bundesliga', country: 'Germany', espnId: 126, color: '#dc2626', logo: '/assets/clubs/freiburg.png' },

  // =========================================================================
  // 6. FRANSIYA — LIGUE 1 (7 clubs: 5 core + 2 new)
  // =========================================================================
  { id: 'psg', name: 'PSG', shortName: 'PSG', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 160, color: '#0055a4', logo: '/assets/clubs/psg.png' },
  { id: 'marseille', name: 'Olympique Marseille', shortName: 'OM', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 176, color: '#2faee0', logo: '/assets/clubs/marseille.png' },
  { id: 'monaco', name: 'AS Monaco', shortName: 'MON', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 174, color: '#e51b22', logo: '/assets/clubs/monaco.png' },
  { id: 'lille', name: 'Lille', shortName: 'LIL', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 166, color: '#e01e13', logo: '/assets/clubs/lille.png' },
  { id: 'lyon', name: 'Olympique Lyon', shortName: 'OL', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 167, color: '#1b63c6', logo: '/assets/clubs/lyon.png' },
  { id: 'nice', name: 'Nice', shortName: 'NIC', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 2502, color: '#dc2626', logo: '/assets/clubs/nice.png' },
  { id: 'lens', name: 'Lens', shortName: 'LEN', category: 'Fransiya', league: 'Ligue 1', country: 'France', espnId: 175, color: '#eab308', logo: '/assets/clubs/lens.png' },

  // =========================================================================
  // 7. PORTUGALIYA VA NIDERLANDIYA (6 clubs)
  // =========================================================================
  { id: 'benfica', name: 'Benfica', shortName: 'SLB', category: 'Portugaliya/NL', league: 'Primeira Liga', country: 'Portugal', espnId: 1929, color: '#e11d48', logo: '/assets/clubs/benfica.png' },
  { id: 'porto', name: 'FC Porto', shortName: 'POR', category: 'Portugaliya/NL', league: 'Primeira Liga', country: 'Portugal', espnId: 437, color: '#00529f', logo: '/assets/clubs/porto.png' },
  { id: 'sporting', name: 'Sporting CP', shortName: 'SCP', category: 'Portugaliya/NL', league: 'Primeira Liga', country: 'Portugal', espnId: 2250, color: '#008057', logo: '/assets/clubs/sporting.png' },
  { id: 'ajax', name: 'Ajax', shortName: 'AJA', category: 'Portugaliya/NL', league: 'Eredivisie', country: 'Netherlands', espnId: 139, color: '#d2122e', logo: '/assets/clubs/ajax.png' },
  { id: 'psv', name: 'PSV Eindhoven', shortName: 'PSV', category: 'Portugaliya/NL', league: 'Eredivisie', country: 'Netherlands', espnId: 148, color: '#ed1c24', logo: '/assets/clubs/psv.png' },
  { id: 'feyenoord', name: 'Feyenoord', shortName: 'FEY', category: 'Portugaliya/NL', league: 'Eredivisie', country: 'Netherlands', espnId: 142, color: '#e4002b', logo: '/assets/clubs/feyenoord.png' },

  // =========================================================================
  // 8. TURKIYA — SUPER LIG (4 clubs)
  // =========================================================================
  { id: 'gal', name: 'Galatasaray', shortName: 'GAL', category: 'Turkiya', league: 'Super Lig', country: 'Turkey', espnId: 432, color: '#fdb912', logo: '/assets/clubs/gal.png' },
  { id: 'fenerbahce', name: 'Fenerbahce', shortName: 'FEN', category: 'Turkiya', league: 'Super Lig', country: 'Turkey', espnId: 436, color: '#facc15', logo: '/assets/clubs/fenerbahce.png' },
  { id: 'besiktas', name: 'Besiktas', shortName: 'BJK', category: 'Turkiya', league: 'Super Lig', country: 'Turkey', espnId: 1895, color: '#9ca3af', logo: '/assets/clubs/besiktas.png' },
  { id: 'trabzonspor', name: 'Trabzonspor', shortName: 'TRA', category: 'Turkiya', league: 'Super Lig', country: 'Turkey', espnId: 997, color: '#7c1d34', logo: '/assets/clubs/trabzonspor.png' },

  // =========================================================================
  // 9. SAUDIYA VA OSIYO (5 clubs)
  // =========================================================================
  { id: 'hil', name: 'Al Hilol', shortName: 'HIL', category: 'Saudiya', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: 929, color: '#0047ab', logo: '/assets/clubs/hil.png' },
  { id: 'al_nassr', name: 'Al Nassr', shortName: 'NSR', category: 'Saudiya', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: 817, color: '#eab308', logo: '/assets/clubs/al_nassr.png' },
  { id: 'al_ittihad', name: 'Al Ittihad', shortName: 'ITT', category: 'Saudiya', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: 2276, color: '#f59e0b', logo: '/assets/clubs/al_ittihad.png' },
  { id: 'al_ahli', name: 'Al Ahli', shortName: 'AHL', category: 'Saudiya', league: 'Saudi Pro League', country: 'Saudi Arabia', espnId: null, color: '#007a3d', logo: '/assets/clubs/al_ahli.png' },
  { id: 'al_sadd', name: 'Al Sadd', shortName: 'SAD', category: 'Saudiya', league: 'Qatar Stars League', country: 'Qatar', espnId: null, color: '#94a3b8', logo: '/assets/clubs/al_sadd.png' },

  // =========================================================================
  // 10. JANUBIY VA SHIMOLIY AMERIKA (9 clubs)
  // =========================================================================
  { id: 'san', name: 'Santos', shortName: 'SAN', category: 'Amerika', league: 'Brasileirao', country: 'Brazil', espnId: null, color: '#cbd5e1', logo: '/assets/clubs/san.png' },
  { id: 'flamengo', name: 'Flamengo', shortName: 'FLA', category: 'Amerika', league: 'Brasileirao', country: 'Brazil', espnId: 819, color: '#c8102e', logo: '/assets/clubs/flamengo.png' },
  { id: 'palmeiras', name: 'Palmeiras', shortName: 'PAL', category: 'Amerika', league: 'Brasileirao', country: 'Brazil', espnId: 2029, color: '#006437', logo: '/assets/clubs/palmeiras.png' },
  { id: 'sao_paulo', name: 'Sao Paulo', shortName: 'SAO', category: 'Amerika', league: 'Brasileirao', country: 'Brazil', espnId: 2026, color: '#dc2626', logo: '/assets/clubs/sao_paulo.png' },
  { id: 'corinthians', name: 'Corinthians', shortName: 'COR', category: 'Amerika', league: 'Brasileirao', country: 'Brazil', espnId: 874, color: '#94a3b8', logo: '/assets/clubs/corinthians.png' },
  { id: 'river_plate', name: 'River Plate', shortName: 'RIV', category: 'Amerika', league: 'Primera Division', country: 'Argentina', espnId: 16, color: '#e30613', logo: '/assets/clubs/river_plate.png' },
  { id: 'boca_juniors', name: 'Boca Juniors', shortName: 'BOC', category: 'Amerika', league: 'Primera Division', country: 'Argentina', espnId: 5, color: '#0033a0', logo: '/assets/clubs/boca_juniors.png' },
  { id: 'inter_miami', name: 'Inter Miami', shortName: 'MIA', category: 'Amerika', league: 'MLS', country: 'USA', espnId: 20232, color: '#f472b6', logo: '/assets/clubs/inter_miami.png' },
  { id: 'la_galaxy', name: 'LA Galaxy', shortName: 'LAG', category: 'Amerika', league: 'MLS', country: 'USA', espnId: 187, color: '#00245d', logo: '/assets/clubs/la_galaxy.png' },

  // =========================================================================
  // 11. BOSHQA YEVROPA (6 clubs)
  // =========================================================================
  { id: 'celtic', name: 'Celtic', shortName: 'CEL', category: 'Boshqa', league: 'Scottish Premiership', country: 'Scotland', espnId: 256, color: '#018749', logo: '/assets/clubs/celtic.png' },
  { id: 'rangers', name: 'Rangers', shortName: 'RAN', category: 'Boshqa', league: 'Scottish Premiership', country: 'Scotland', espnId: 257, color: '#1b458f', logo: '/assets/clubs/rangers.png' },
  { id: 'club_brugge', name: 'Club Brugge', shortName: 'CLB', category: 'Boshqa', league: 'Boshqa Yevropa', country: 'Belgium', espnId: 570, color: '#005ba9', logo: '/assets/clubs/club_brugge.png' },
  { id: 'shakhtar_donetsk', name: 'Shakhtar Donetsk', shortName: 'SHK', category: 'Boshqa', league: 'Boshqa Yevropa', country: 'Ukraine', espnId: 493, color: '#f97316', logo: '/assets/clubs/shakhtar_donetsk.png' },
  { id: 'dinamo_zagreb', name: 'Dinamo Zagreb', shortName: 'DZG', category: 'Boshqa', league: 'Boshqa Yevropa', country: 'Croatia', espnId: 597, color: '#00529f', logo: '/assets/clubs/dinamo_zagreb.png' },
  { id: 'olympiacos', name: 'Olympiacos', shortName: 'OLY', category: 'Boshqa', league: 'Boshqa Yevropa', country: 'Greece', espnId: 435, color: '#dc2626', logo: '/assets/clubs/olympiacos.png' }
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
    'al-hilol': 'hil',
    'al hilol': 'hil',
    'al-nassr': 'al_nassr',
    'al nassr': 'al_nassr',
    'al-ittihad': 'al_ittihad',
    'al ittihad': 'al_ittihad',
    'al-ahli': 'al_ahli',
    'al ahli': 'al_ahli',
    'al-sadd': 'al_sadd',
    'al sadd': 'al_sadd',
    pakhtakor: 'paxtakor',
    'paxtakor toshkent': 'paxtakor',
    'neftchi fargona': 'neftchi',
    "neftchi farg'ona": 'neftchi',
    'navbahor namangan': 'navbahor',
    'nasaf qarshi': 'nasaf',
    'lokomotiv toshkent': 'lokomotiv_uz',
    agmk: 'okmk',
    'fc agmk': 'okmk',
    bukhara: 'buxoro',
    'dinamo samarqand': 'dinamo_uz',
    sogdiana: 'sogdiyona',
    sogdiyona: 'sogdiyona',
    surkhon: 'surxon',
    khorezm: 'xorazm',
    kokand: 'qoqon_1912',
    'kokand 1912': 'qoqon_1912',
    'qoqon-1912': 'qoqon_1912',
    mashal: 'mashal',
    psv: 'psv',
    'psv eindhoven': 'psv',
    gladbach: 'monchengladbach',
    'borussia monchengladbach': 'monchengladbach',
    'west ham': 'west_ham',
    'nottingham': 'nottingham_forest',
    'sao paulo fc': 'sao_paulo',
    'são paulo': 'sao_paulo'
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
  CLUB_CATEGORIES,
  CLUB_LEAGUES,
  CLUBS,
  CLUB_MAP,
  getClubById,
  getClubByName,
  resolveClub
};
