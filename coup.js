import {SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY} from './supabase-config.js';

// Usa um CDN alternativo caso o primeiro não consiga entregar o módulo.
let createClient;
try {
 const supabaseModule = await import('https://esm.sh/@supabase/supabase-js@2.58.0');
 createClient = supabaseModule.createClient;
} catch (primaryError) {
 try {
  const supabaseModule = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.58.0/+esm');
  createClient = supabaseModule.createClient;
 } catch (fallbackError) {
  window.coupLoadError = 'falha ao carregar a biblioteca Supabase pelos dois CDNs: ' + (fallbackError?.message || primaryError?.message || 'erro de rede');
  const errorBox = document.getElementById('create-error');
  if (errorBox) errorBox.textContent = 'Não foi possível carregar os componentes do jogo. Verifique a conexão e atualize a página. Detalhe: ' + window.coupLoadError;
  throw fallbackError;
 }
}

const db=createClient(SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,{auth:{storageKey:'coup_guest_auth',persistSession:true,autoRefreshToken:true}});
const $=id=>document.getElementById(id);
const labels={duke:'Duque',captain:'Capitão',ambassador:'Embaixador',contessa:'Condessa',assassin:'Assassino',inquisitor:'Inquisidor'};
const eventLabels={game_prepared:'Partida preparada',income_taken:'Renda extra',action_declared:'Ação declarada',action_blocked:'Bloqueio declarado',action_resolved:'Ação resolvida',challenge_resolved:'Contestação resolvida',coup_declared:'Golpe declarado',coup_resolved:'Golpe resolvido',assassination_resolved:'Assassinato resolvido',religion_converted:'Conversão religiosa',asylum_claimed:'Reivindicação do Asilo',asylum_claim_resolved:'Asilo reivindicado',asylum_challenge_resolved:'Contestação do Asilo',ambassador_exchange_resolved:'Troca do Embaixador',inquisitor_inspection_resolved:'Inspeção do Inquisidor',player_surrendered:'Desistência'};
let roomId=null,gameId=null,roomCode='',lobby=null,game=null,myCards=[],specialOptions=null,channel=null,subscribedGameId=null,poll=null,selectedCard=null;
let busy=false;

function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function msg(id,text,bad=true){$(id).textContent=text||'';$(id).className='message'+(bad?' error':'');}
function setBusy(v){busy=v;document.body.classList.toggle('busy',v);}
async function rpc(name,args={}){const {data,error}=await db.rpc(name,args);if(error)throw new Error(error.message);return data;}
async function ensureGuest(){
 const {data:{session}}=await db.auth.getSession();
 if(!session){const {data,error}=await db.auth.signInAnonymously();if(error)throw error;return data.user;}
 return session.user;
}
function saveRoom(){localStorage.setItem('coup_room_id',roomId||'');localStorage.setItem('coup_room_code',roomCode||'');localStorage.setItem('coup_game_id',gameId||'');}
function normalizeRow(data){return Array.isArray(data)?data[0]:data;}
function show(id){$(id).classList.remove('hidden');}
function hide(id){$(id).classList.add('hidden');}
function currentPlayer(){return game?.players?.find(p=>p.is_me)||null;}
function isMyTurn(){return !!game&&game.game.active_player_id===currentPlayer()?.id&&game.game.status!=='finished';}
function alivePlayers(){return (game?.players||[]).filter(p=>p.influences_remaining>0);}
function targets(excludeId){return alivePlayers().filter(p=>p.id!==excludeId);}
function playerSelect(id,excludeId){return '<select id="'+id+'"><option value="">Escolha o alvo</option>'+targets(excludeId).map(p=>'<option value="'+esc(p.id)+'">'+esc(p.display_name)+'</option>').join('')+'</select>';}
function cardButtons(cards,actionLabel){return '<div class="card-select">'+cards.map(c=>'<button type="button" data-card-position="'+c.card_position+'">'+esc(labels[c.character]||c.character)+' · posição '+(c.card_position+1)+'</button>').join('')+'</div><p class="tiny-note">'+esc(actionLabel||'Selecione uma carta.')+'</p>';}
async function refreshLobby(){
 if(!roomId)return;
 lobby=await rpc('coup_get_lobby',{p_room_id:roomId});
 roomCode=lobby.room.code;
 if(lobby.room.game_id){gameId=lobby.room.game_id;saveRoom();await subscribe();await refreshGame();return;}
 renderLobby();
}
function renderLobby(){
 hide('entry');hide('game');show('lobby');
 $('room-code').textContent=roomCode;
 $('lobby-description').textContent=(lobby.room.mode==='religious'?'Modo religioso · Religiões alternadas':'Modo clássico')+' · '+lobby.players.length+' jogador(es)';
 $('lobby-players').innerHTML=lobby.players.map(p=>'<div class="player-card '+(p.is_me?'me':'')+'"><div class="player-name">'+esc(p.display_name)+(p.is_host?' <span class="host-tag">ANFITRIÃO</span>':'')+'</div><div class="player-meta">'+(p.religion?esc(p.religion==='catholic'?'Católica':'Protestante')+' · ':'')+(p.is_ready?'<span class="ready-tag">PRONTO</span>':'Aguardando')+'</div></div>').join('');
 const me=lobby.players.find(p=>p.is_me);
 $('ready-button').textContent=me?.is_ready?'Cancelar prontidão':'Estou pronto';
 const host=lobby.room.is_host;
 $('start-button').classList.toggle('hidden',!host);
 $('start-button').disabled=lobby.players.length<2||!lobby.players.every(p=>p.is_ready);
 msg('lobby-message','',false);
}
async function subscribe(){
 const desiredGameId=gameId||'';
 if(channel&&subscribedGameId===desiredGameId)return;
 if(channel)await db.removeChannel(channel);
 let builder=db.channel('coup-room-'+roomId)
  .on('postgres_changes',{event:'*',schema:'public',table:'coup_players',filter:'room_id=eq.'+roomId},()=>refreshLobby().catch(showError))
  .on('postgres_changes',{event:'*',schema:'public',table:'coup_rooms',filter:'id=eq.'+roomId},()=>refreshLobby().catch(showError))
  .on('postgres_changes',{event:'*',schema:'public',table:'coup_games',filter:'room_id=eq.'+roomId},()=>{if(gameId)refreshGame().catch(showError);else refreshLobby().catch(showError);});
 if(gameId)builder=builder.on('postgres_changes',{event:'INSERT',schema:'public',table:'coup_game_events',filter:'game_id=eq.'+gameId},()=>refreshGame().catch(showError));
 channel=builder.subscribe();subscribedGameId=desiredGameId;
}
async function refreshGame(){
 if(!gameId)return;
 await subscribe();
 game=await rpc('coup_get_game_state',{p_game_id:gameId});
 myCards=await rpc('coup_get_my_cards',{p_game_id:gameId});
 specialOptions=null;
 if(game.pending_special_action&&game.pending_special_action.actor_player_id===currentPlayer()?.id){
  try{specialOptions=await rpc('coup_get_special_options',{p_game_id:gameId,p_action_id:game.pending_special_action.action_id});}catch{}
 }
 renderGame();
}
function renderGame(){
 hide('entry');hide('lobby');show('game');
 const me=currentPlayer();
 const winner=game.game.status==='finished'?alivePlayers()[0]:null;
 const replayButton=$('restart-game-button');if(replayButton)replayButton.classList.toggle('hidden',game.game.status!=='finished'||!lobby?.room?.is_host);
 $('game-subtitle').textContent=game.game.status==='finished'?'Partida encerrada'+(winner?' · Vencedor: '+winner.display_name:''):'Turno '+game.game.turn_number+' · '+(game.mode==='religious'?'Modo religioso':'Modo clássico');
 const asylumStat=$('asylum-stat');if(asylumStat)asylumStat.classList.toggle('hidden',game.mode!=='religious');
 $('asylum-coins').textContent=game.asylum_coins||0;
 $('deck-count').textContent=game.deck_remaining??'—';
 $('turn-label').textContent=game.game.status==='finished'?'PARTIDA ENCERRADA':(game.game.active_player_id===me?.id?'SUA VEZ':'AGUARDANDO '+(game.players.find(p=>p.id===game.game.active_player_id)?.display_name||'JOGADOR').toUpperCase());
 $('game-players').innerHTML=game.players.map(p=>'<div class="player-card '+(p.is_me?'me ':'')+(p.id===game.game.active_player_id?'active':'')+'"><div class="player-name">'+esc(p.display_name)+(p.is_me?' <span class="host-tag">VOCÊ</span>':'')+'</div><div class="player-meta"><span class="player-coins">◈ '+p.coins+' moedas</span> · '+p.influences_remaining+' carta(s)<br>'+(p.religion?esc(p.religion==='catholic'?'Católica':'Protestante'):'Clássico')+'</div></div>').join('');
 $('my-cards').innerHTML=myCards.length?myCards.map(c=>'<div class="influence-card"><span class="suit">CARTA '+(c.card_position+1)+'</span><strong>'+esc(labels[c.character]||c.character)+'</strong><span class="position">CARTA PRIVADA</span></div>').join(''):'<p class="muted">Você não possui cartas.</p>';
 $('dead-cards').innerHTML=game.revealed_cards?.length?game.revealed_cards.map(c=>'<span class="dead-card">'+esc(labels[c.character]||c.character)+'</span>').join(''):'<span class="muted tiny">Nenhuma carta revelada.</span>';
 $('event-log').innerHTML=(game.events||[]).map(e=>'<div class="event"><strong>'+esc(e.actor_name||'Sistema')+'</strong> · '+esc(eventLabels[e.event_type]||e.event_type)+'<br><span>'+esc(eventSummary(e))+'</span></div>').join('')||'<p class="muted tiny">Nenhum evento ainda.</p>';
 renderPending();
 renderActions();
}
function eventSummary(e){const p=e.payload||{};if(e.event_type==='player_surrendered')return 'Desistiu da partida e perdeu todas as cartas';if(e.event_type==='income_taken')return '+1 moeda';if(e.event_type==='action_resolved')return ({tax:'Imposto do Duque',foreign_aid:'Ajuda externa',steal:'Roubo',assassinate:'Assassinato'}[p.action_type]||p.action_type||'ação')+' · '+(p.amount||0)+' moeda(s)';if(e.event_type==='action_declared')return (p.action_type||'').replace('_',' ')+' · '+(p.claimed_character?labels[p.claimed_character]||p.claimed_character:'');if(e.event_type==='religion_converted')return 'Custo: '+p.cost+' · '+(p.new_religion||'');if(e.event_type==='challenge_resolved')return p.claim_true?'A pessoa desafiada realmente tinha a carta declarada':'A pessoa desafiada estava blefando';if(e.event_type==='coup_resolved'||e.event_type==='assassination_resolved')return 'Carta revelada: '+(labels[p.revealed_character]||p.revealed_character||'');if(e.event_type==='asylum_claim_resolved')return 'Recebeu '+p.amount_awarded+' moedas';return '';}
function renderActions(){
 const root=$('actions'),me=currentPlayer();
 const pending=game.pending_action||game.pending_coup||game.pending_assassination||game.pending_asylum_claim||game.pending_special_action;
 const previousSelections={};
 root.querySelectorAll('select[id]').forEach(s=>{previousSelections[s.id]=s.value;});
 if(!isMyTurn()||pending||game.game.status==='finished'){
  $('actions-panel').classList.toggle('hidden',!!pending);
  $('turn-hint').textContent=game.game.status==='finished'?(lobby?.room?.is_host?'Reinicie para jogar novamente.':'Aguardando o anfitrião reiniciar a partida.'):'Aguarde sua vez.';
  root.innerHTML='';return;
 }
 $('actions-panel').classList.remove('hidden');
 $('turn-hint').textContent='Ações de '+me.display_name+' · '+(me.coins>=10?'golpe obrigatório (10+ moedas)':'escolha uma ação');
 const group=(name,claim,content)=>'<section class="action-group"><div class="action-group-head"><strong>'+name+'</strong><span>'+claim+'</span></div><div class="action-group-body">'+content+'</div></section>';
 const target=id=>playerSelect(id,me.id);
 let html='<p class="action-owner">Jogador ativo: <strong>'+esc(me.display_name)+'</strong></p>';
 if(me.coins>=10){
  html+=group('Golpe obrigatório','Ação geral · 7 moedas','<div class="action-form">'+target('coup-target')+'<button class="primary" data-action="coup">Aplicar golpe</button></div>');
 }else{
  html+=group('Ações gerais','Sem declarar personagem','<button data-action="income">Renda extra · +1 moeda</button><button data-action="aid">Ajuda externa · +2 moedas</button>');
  html+=group('Duque','Declaração: “Tenho o Duque”','<button data-action="tax">Imposto · +3 moedas</button>');
  html+=group('Capitão','Declaração: “Tenho o Capitão”','<div class="action-form">'+target('steal-target')+'<button data-action="steal">Roubar · até 2 moedas</button></div>');
  html+=group('Assassino','Declaração: “Tenho o Assassino”','<div class="action-form">'+target('assassinate-target')+'<button data-action="assassinate">Assassinar · 3 moedas</button></div>');
  if(me.coins>=7)html+=group('Golpe','Ação geral · 7 moedas','<div class="action-form">'+target('coup-target')+'<button class="primary" data-action="coup">Aplicar golpe</button></div>');
  html+=group('Embaixador','Declaração: “Tenho o Embaixador”','<button data-action="ambassador">Trocar cartas</button>');
  html+=group('Inquisidor','Declaração: “Tenho o Inquisidor”','<div class="action-form">'+target('inquisitor-target')+'<button data-action="inquisitor-target">Inspecionar jogador</button><button data-action="inquisitor-deck">Inspecionar baralho</button></div>');
  if(game.mode==='religious')html+=group('Ações religiosas','Exclusivas do modo religioso','<button data-action="convert-self">Converter minha religião · 1 moeda</button><div class="action-form">'+target('convert-target')+'<button data-action="convert-target">Forçar conversão · 2 moedas</button></div>'+(game.asylum_coins>0?'<button data-action="asylum-claim">Reivindicar o Asilo · '+game.asylum_coins+' moedas</button>':''));
 }
 root.innerHTML=html;
 Object.entries(previousSelections).forEach(([id,value])=>{const select=$(id);if(select&&[...select.options].some(o=>o.value===value))select.value=value;});
}
function canChallenge(claimantId){
 const me=currentPlayer(),claimant=game.players.find(p=>p.id===claimantId);
 if(!me||me.id===claimantId)return false;
 if(game.mode!=='religious')return true;
 const religions=new Set(alivePlayers().map(p=>p.religion).filter(Boolean));
 if(religions.size<=1)return true;
 return !claimant||me.religion!==claimant.religion;
}
function renderPending(){
 const root=$('pending-content'),me=currentPlayer();
 const a=game.pending_action,coup=game.pending_coup,ass=game.pending_assassination,asylum=game.pending_asylum_claim,sp=game.pending_special_action;
 if(!a&&!coup&&!ass&&!asylum&&!sp){hide('pending-panel');return;}
 show('pending-panel');let title='Ação pendente',html='';
 if(a&&a.status==='resolving'&&ass){
  title='Assassinato de '+(ass.actor_name||'jogador')+': escolha da carta';
  if(me.id===ass.target_player_id){
   html='<p>Você foi alvo de um assassinato. Escolha uma carta para revelar.</p>'+cardButtons(myCards,'A carta será removida definitivamente do baralho.')+'<button class="secondary" data-action="resolve-assassination">Revelar carta</button>';
  }else html='<p>'+esc(ass.actor_name)+' está tentando assassinar '+esc(ass.target_name)+'.</p>';
 }else if(a&&a.status==='resolving'&&sp){
  title=sp.operation_type==='ambassador_exchange'?'Troca do Embaixador':'Inspeção do Inquisidor';
  if(me.id===sp.actor_player_id&&specialOptions){
   if(sp.operation_type==='ambassador_exchange'){
    html='<p>Escolha exatamente duas cartas para manter. As demais voltam ao baralho e são embaralhadas.</p><div class="choice-row">'+specialOptions.options.map(o=>'<label><input type="checkbox" value="'+o.option_id+'" class="keep-option"> '+esc(labels[o.character])+' <small>('+ (o.source_type==='hand'?'sua':'baralho')+')</small></label>').join('')+'</div><button class="secondary" data-action="resolve-ambassador">Confirmar troca</button>';
   }else{
    html='<p>Você viu uma carta: <strong>'+esc(labels[specialOptions.revealed_character])+'</strong>.</p><p class="muted">Origem: '+(specialOptions.source_player_name?'jogador '+esc(specialOptions.source_player_name):'baralho')+'. Você pode ficar com ela ou devolver.</p>'+cardButtons(myCards,'Escolha uma das suas cartas para entregar em troca.')+'<div class="pending-actions"><button class="secondary" data-action="inquisitor-exchange">Trocar</button><button data-action="inquisitor-decline">Devolver sem trocar</button></div>';
   }
  }else html='<p>'+esc(game.players.find(p=>p.id===sp.actor_player_id)?.display_name||'O jogador')+' está resolvendo uma habilidade privada.</p>';
 }else if(a){
  title='Ação de '+(a.actor_name||'jogador')+': '+({foreign_aid:'Ajuda externa',tax:'Imposto do Duque',steal:'Roubo',assassinate:'Assassinato',ambassador_exchange:'Embaixador',inquisitor_inspect:'Inquisidor'}[a.action_type]||a.action_type);
  if(a.status==='awaiting_response'){
   html='<p>'+esc(a.actor_name)+' declarou '+esc(labels[a.claimed_character]||a.action_type)+'.</p>';
   if(a.next_responder_player_id===me.id){
    html+='<p>É sua vez de responder.</p><div class="pending-actions"><button data-action="pass-response">Passar</button>';
    if(a.claimed_character&&canChallenge(a.actor_player_id))html+='<button class="secondary" data-action="challenge-action">Contestar declaração</button>';
    html+='</div>';
   }else html+='<p class="muted">Aguardando '+esc(a.next_responder_name||'o próximo jogador')+' responder.</p>';
  }else if(a.status==='awaiting_block'){
   html='<p>'+esc(a.actor_name)+' aguarda respostas para '+esc(a.action_type)+'.</p>';
   if(a.next_responder_player_id===me.id){
    html+='<div class="pending-actions"><button data-action="pass-response">Passar</button>';
    const canBlock=(a.action_type==='foreign_aid'&&me.id!==a.actor_player_id)||((a.action_type==='steal'||a.action_type==='assassinate')&&me.id===a.target_player_id);
    if(canBlock){
     const opts=a.action_type==='foreign_aid'?['duke']:a.action_type==='steal'?['captain','ambassador','inquisitor']:['contessa'];
     opts.forEach(x=>{html+='<button class="secondary block-choice" data-action="block" data-character="'+x+'">Bloquear se declarando como '+labels[x]+'</button>';});
    }
    html+='</div>';
   }else html+='<p class="muted">Aguardando '+esc(a.next_responder_name||'o próximo jogador')+' responder.</p>';
  }else if(a.status==='awaiting_block_challenge'){
   html='<p>'+esc(a.blocker_name)+' bloqueou usando '+esc(labels[a.blocker_character]||a.blocker_character)+'.</p>';
   if(a.next_responder_player_id===me.id){
    html+='<div class="pending-actions"><button data-action="pass-response">Passar</button>';
    if(canChallenge(a.blocker_player_id))html+='<button class="secondary" data-action="challenge-block">Contestar bloqueio</button>';
    html+='</div>';
   }else html+='<p class="muted">Aguardando '+esc(a.next_responder_name||'o próximo jogador')+' responder.</p>';
  }else if(a.status==='resolving'&&a.pending_challenge){
   const challenge=a.pending_challenge;
   const claimantId=challenge.challenged_player_id;
   const claimantHasClaim=me.id===claimantId&&myCards.some(c=>c.character===(challenge.claim_type==='action'?a.claimed_character:a.blocker_character));
   if(me.id===claimantId&&!claimantHasClaim){
    html='<p>Você não possui o personagem declarado. Escolha uma carta sua para revelar.</p>'+cardButtons(myCards)+'<button class="secondary" data-action="resolve-challenge">Revelar carta</button>';
   }else if(me.id===claimantId&&claimantHasClaim){
    html='<p>Você comprovou sua declaração. O desafiante deve escolher uma carta para revelar.</p>';
   }else if(me.id===challenge.challenger_player_id){
    html='<p>A declaração foi comprovada. Escolha uma de suas cartas para revelar.</p>'+cardButtons(myCards)+'<button class="secondary" data-action="resolve-challenge">Revelar carta</button>';
   }else html='<p>A contestação está sendo resolvida pelos jogadores envolvidos.</p>';
  }else if(a.status==='resolving'){
   html='<p>A ação está sendo resolvida.</p>';
  }
 }else if(coup){
  title='Golpe de '+(coup.actor_name||'jogador')+': escolha da carta';
  if(me.id===coup.actor_player_id){
   const target=game.players.find(p=>p.id===coup.target_player_id);
   html='<p>Escolha uma carta de '+esc(coup.target_name)+'. Você não verá a identidade antes da escolha.</p><div class="card-select">'+(target?.active_card_positions||[]).map(pos=>'<button data-coup-position="'+pos+'">Carta '+(pos+1)+'</button>').join('')+'</div><button class="secondary" data-action="resolve-coup" disabled id="resolve-coup-btn">Confirmar golpe</button>';
  }else html='<p>'+esc(coup.actor_name)+' está escolhendo qual carta você perderá.</p>';
 }else if(ass){
  title='Assassinato: escolha da carta';
  if(me.id===ass.target_player_id)html='<p>Escolha uma carta para revelar.</p>'+cardButtons(myCards)+'<button class="secondary" data-action="resolve-assassination">Revelar carta</button>';
  else html='<p>'+esc(ass.actor_name)+' está tentando assassinar '+esc(ass.target_name)+'.</p>';
 }else if(sp){
  title=sp.operation_type==='ambassador_exchange'?'Troca do Embaixador':'Inspeção do Inquisidor';
  html='<p>O jogador responsável está resolvendo uma habilidade privada.</p>';
 }else if(asylum){
  title='Reivindicação do Asilo de '+(asylum.actor_name||'jogador');
  if(asylum.status==='awaiting_response'){
   if(me.id!==asylum.actor_player_id){
    html='<p>'+esc(asylum.actor_name)+' afirma que não possui o Duque e reivindica '+game.asylum_coins+' moedas.</p>';
    if(asylum.next_responder_player_id===me.id){
     html+='<div class="pending-actions"><button data-action="pass-asylum">Passar</button>';
     if(canChallenge(asylum.actor_player_id))html+='<button class="secondary" data-action="challenge-asylum">Contestar</button>';
     html+='</div>';
    }else html+='<p class="muted">Aguardando '+esc(asylum.next_responder_name||'o próximo jogador')+' responder.</p>';
   }else html='<p>Você afirmou não possuir o Duque. Aguarde as respostas.</p>';
  }else{
   if(me.id===asylum.actor_player_id){
    if(myCards.some(c=>c.character==='duke'))html='<p>Você possui o Duque. Revele-o para provar que a reivindicação era falsa.</p>'+cardButtons(myCards.filter(c=>c.character==='duke'))+'<button class="secondary" data-action="resolve-asylum">Revelar Duque</button>';
    else html='<p>Você não possui o Duque. O desafiante deve escolher uma carta para perder.</p>';
   }else if(me.id===asylum.challenger_player_id){
    html='<p>A contestação está sendo resolvida. Se você perdeu, escolha uma carta sua para revelar.</p>'+cardButtons(myCards)+'<button class="secondary" data-action="resolve-asylum">Revelar carta</button>';
   }else html='<p>A contestação do Asilo está sendo resolvida pelos jogadores envolvidos.</p>';
  }
 }
 $('pending-title').textContent=title;root.innerHTML=html;
}
const ruleDetails={"duke":["Duque","Ação: declare Imposto para receber 3 moedas. Bloqueio: pode impedir a Ajuda Externa de qualquer jogador. A declaração pode ser contestada."],"assassin":["Assassino","Ação: pague 3 moedas para tentar eliminar uma carta de outro jogador. O alvo pode bloquear declarando Condessa. A declaração de Assassino pode ser contestada."],"captain":["Capitão","Ação: roube até 2 moedas de outro jogador. Bloqueio: impede que roubem suas moedas. A declaração pode ser contestada."],"ambassador":["Embaixador","Ação: consulte cartas do baralho e escolha quais manter, devolvendo as demais e embaralhando. Bloqueio: impede roubos contra você."],"contessa":["Condessa","Não possui ação ativa. Bloqueia tentativas de assassinato contra você. A declaração de bloqueio pode ser contestada."],"inquisitor":["Inquisidor","Ação especial: inspecione uma carta de outro jogador ou do baralho e decida se deseja trocá-la por uma das suas. Se não trocar, a carta volta ao seu lugar (a do baralho é embaralhada novamente). Bloqueio: impede roubos contra você."]};
function showError(e){console.error(e);msg('game-message',e.message||String(e));}
async function doAction(action,character=null){
 if(busy)return;setBusy(true);msg('game-message','',false);
 try{
  if(action==='income')await rpc('coup_take_income',{p_game_id:gameId});
  else if(action==='tax')await rpc('coup_take_tax',{p_game_id:gameId});
  else if(action==='aid')await rpc('coup_take_foreign_aid',{p_game_id:gameId});
  else if(action==='steal')await rpc('coup_declare_steal',{p_game_id:gameId,p_target_player_id:$('steal-target').value});
  else if(action==='assassinate')await rpc('coup_declare_assassination',{p_game_id:gameId,p_target_player_id:$('assassinate-target').value});
  else if(action==='coup')await rpc('coup_declare_coup',{p_game_id:gameId,p_target_player_id:$('coup-target').value});
  else if(action==='ambassador')await rpc('coup_declare_ambassador_exchange',{p_game_id:gameId});
  else if(action==='inquisitor-deck')await rpc('coup_declare_inquisitor_inspection',{p_game_id:gameId,p_target_player_id:null});
  else if(action==='inquisitor-target')await rpc('coup_declare_inquisitor_inspection',{p_game_id:gameId,p_target_player_id:$('inquisitor-target').value});
  else if(action==='convert-self')await rpc('coup_convert_religion',{p_game_id:gameId,p_target_player_id:null});
  else if(action==='convert-target')await rpc('coup_convert_religion',{p_game_id:gameId,p_target_player_id:$('convert-target').value});
  else if(action==='asylum-claim')await rpc('coup_claim_asylum',{p_game_id:gameId});
  else if(action==='pass-response')await rpc('coup_pass_response',{p_game_id:gameId,p_action_id:game.pending_action.id});
  else if(action==='challenge-action')await rpc('coup_challenge_action',{p_game_id:gameId,p_action_id:game.pending_action.id,p_claim_type:'action'});
  else if(action==='challenge-block')await rpc('coup_challenge_action',{p_game_id:gameId,p_action_id:game.pending_action.id,p_claim_type:'block'});
  else if(action==='block')await rpc('coup_block_action',{p_game_id:gameId,p_action_id:game.pending_action.id,p_character:character});
  else if(action==='resolve-challenge')await rpc('coup_resolve_action_challenge',{p_game_id:gameId,p_challenge_id:game.pending_action.pending_challenge.id,p_loser_card_position:selectedCard});
  else if(action==='resolve-coup')await rpc('coup_resolve_coup',{p_game_id:gameId,p_pending_coup_id:game.pending_coup.id,p_card_position:selectedCard});
  else if(action==='resolve-assassination')await rpc('coup_resolve_assassination',{p_game_id:gameId,p_pending_assassination_id:game.pending_assassination.id,p_card_position:selectedCard});
  else if(action==='resolve-ambassador'){
   const keep=[...document.querySelectorAll('.keep-option:checked')].map(x=>x.value);
   await rpc('coup_resolve_ambassador_exchange',{p_game_id:gameId,p_action_id:game.pending_special_action.action_id,p_keep_option_ids:keep});
  }else if(action==='inquisitor-exchange')await rpc('coup_resolve_inquisitor_inspection',{p_game_id:gameId,p_action_id:game.pending_special_action.action_id,p_exchange:true,p_own_card_position:selectedCard});
  else if(action==='inquisitor-decline')await rpc('coup_resolve_inquisitor_inspection',{p_game_id:gameId,p_action_id:game.pending_special_action.action_id,p_exchange:false,p_own_card_position:null});
  else if(action==='pass-asylum')await rpc('coup_pass_asylum_response',{p_game_id:gameId,p_claim_id:game.pending_asylum_claim.id});
  else if(action==='challenge-asylum')await rpc('coup_challenge_asylum',{p_game_id:gameId,p_claim_id:game.pending_asylum_claim.id});
  else if(action==='resolve-asylum')await rpc('coup_resolve_asylum_challenge',{p_game_id:gameId,p_claim_id:game.pending_asylum_claim.id,p_loser_card_position:selectedCard});
  selectedCard=null;await refreshGame();
 }catch(e){showError(e);}finally{setBusy(false);}
}
$('open-card-guide').addEventListener('click',()=>show('card-guide'));
$('restart-game-button').addEventListener('click',async()=>{
 if(busy||!gameId||game?.game?.status!=='finished'||!lobby?.room?.is_host)return;
 if(!window.confirm('Jogar novamente com os jogadores que permanecerem na sala? A partida será reiniciada e todos precisarão ficar prontos.'))return;
 setBusy(true);
 try{
  await rpc('coup_reopen_finished_game',{p_game_id:gameId});
  gameId=null;game=null;myCards=[];selectedCard=null;saveRoom();
  await subscribe();await refreshLobby();
 }catch(e){showError(e);}finally{setBusy(false);}
});
async function leaveCurrentGame(){
 if(busy)return;
 if(!gameId){alert('Não foi possível identificar esta partida. Atualize a página e tente novamente.');return;}
 const finished=game?.game?.status==='finished';
 if(!window.confirm(finished?'Sair desta partida encerrada?':'Desistir desta partida? Você perderá todas as suas cartas e será eliminado.'))return;
 const button=$('leave-game-button');
 setBusy(true);if(button)button.disabled=true;
 msg('game-message','Processando sua desistência...',false);
 try{
  if(finished){await rpc('coup_leave_finished_game',{p_game_id:gameId});}
  else {const result=await rpc('coup_surrender_game',{p_game_id:gameId});if(!result||result.success!==true)throw new Error('O servidor não confirmou sua desistência.');}
  if(channel){await db.removeChannel(channel);channel=null;subscribedGameId=null;}
  localStorage.removeItem('coup_room_id');localStorage.removeItem('coup_room_code');localStorage.removeItem('coup_game_id');
  roomId=null;gameId=null;roomCode='';lobby=null;game=null;myCards=[];
  hide('game');hide('lobby');show('entry');
  msg('create-error','Você saiu da partida.',false);
 }catch(e){
  const detail=e?.message||String(e);
  msg('game-message','Não foi possível sair: '+detail,true);
  alert('Não foi possível sair da partida. '+detail);
 }finally{
  setBusy(false);if(button)button.disabled=false;
 }
}
document.addEventListener('click',e=>{
 const leave=e.target.closest('#leave-game-button');
 if(!leave)return;
 e.preventDefault();e.stopPropagation();
 leaveCurrentGame();
},true);
$('close-card-guide').addEventListener('click',()=>hide('card-guide'));
$('card-guide').addEventListener('click',e=>{if(e.target.id==='card-guide')hide('card-guide');});
document.addEventListener('click',e=>{const rule=e.target.closest('[data-rule]');if(rule){const item=ruleDetails[rule.dataset.rule];if(item){$('rule-detail').innerHTML='<h3>'+esc(item[0])+'</h3><p>'+esc(item[1])+'</p>';document.querySelectorAll('[data-rule]').forEach(b=>b.classList.toggle('selected',b===rule));}}});
document.addEventListener('click',e=>{
 const card=e.target.closest('[data-card-position]');if(card){selectedCard=Number(card.dataset.cardPosition);document.querySelectorAll('[data-card-position]').forEach(b=>b.classList.toggle('selected',b===card));return;}
 const coupPos=e.target.closest('[data-coup-position]');if(coupPos){selectedCard=Number(coupPos.dataset.coupPosition);document.querySelectorAll('[data-coup-position]').forEach(b=>b.classList.toggle('selected',b===coupPos));$('resolve-coup-btn').disabled=false;return;}
 const btn=e.target.closest('[data-action]');if(btn){const action=btn.dataset.action;if(['steal','assassinate','coup','inquisitor-target','convert-target'].includes(action)){const id=action==='steal'?'steal-target':action==='assassinate'?'assassinate-target':action==='coup'?'coup-target':action==='inquisitor-target'?'inquisitor-target':'convert-target';if(!$(id)?.value){msg('game-message','Escolha um alvo antes de continuar.');return;}}if(['resolve-challenge','resolve-coup','resolve-assassination','inquisitor-exchange','resolve-asylum'].includes(action)&&selectedCard===null){msg('game-message','Selecione uma carta primeiro.');return;}doAction(action,btn.dataset.character||null);}
});
$('create-form').addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;setBusy(true);msg('create-error','',false);
 try{await ensureGuest();const rows=await rpc('coup_create_room',{p_display_name:$('create-name').value.trim(),p_mode:$('create-mode').value});const row=normalizeRow(rows);roomId=row.room_id;roomCode=row.room_code;saveRoom();await subscribe();await refreshLobby();}
 catch(err){msg('create-error',err.message);}finally{setBusy(false);}
});
$('join-form').addEventListener('submit',async e=>{
 e.preventDefault();if(busy)return;setBusy(true);msg('join-error','',false);
 try{await ensureGuest();const rows=await rpc('coup_join_room',{p_code:$('join-code').value.trim().toUpperCase(),p_display_name:$('join-name').value.trim()});const row=normalizeRow(rows);roomId=row.room_id;roomCode=row.room_code;saveRoom();await subscribe();await refreshLobby();}
 catch(err){msg('join-error',err.message);}finally{setBusy(false);}
});
$('ready-button').addEventListener('click',async()=>{if(busy)return;setBusy(true);try{const me=lobby.players.find(p=>p.is_me);await rpc('coup_set_ready',{p_room_id:roomId,p_ready:!me.is_ready});await refreshLobby();}catch(e){msg('lobby-message',e.message);}finally{setBusy(false);}});
$('start-button').addEventListener('click',async()=>{if(busy)return;setBusy(true);try{const result=await rpc('coup_prepare_game',{p_room_id:roomId});gameId=result.game_id;saveRoom();await refreshGame();}catch(e){msg('lobby-message',e.message);}finally{setBusy(false);}});
$('leave-button').addEventListener('click',async()=>{if(busy)return;setBusy(true);try{await rpc('coup_leave_room',{p_room_id:roomId});localStorage.removeItem('coup_room_id');localStorage.removeItem('coup_room_code');localStorage.removeItem('coup_game_id');roomId=null;gameId=null;hide('lobby');show('entry');}catch(e){msg('lobby-message',e.message);}finally{setBusy(false);}});
$('copy-code').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(roomCode);$('copy-code').textContent='Copiado!';setTimeout(()=>$('copy-code').textContent='Copiar',1200);}catch{}});
$('back-entry').addEventListener('click',()=>location.reload());
async function boot(){
 try{await ensureGuest();$('session-label').textContent='Sessão de convidado ativa';const saved=localStorage.getItem('coup_room_id');if(saved){roomId=saved;roomCode=localStorage.getItem('coup_room_code')||'';await subscribe();await refreshLobby();}else show('entry');
 }catch(e){msg('create-error','Não foi possível iniciar sessão de convidado: '+e.message);}
}
boot();
poll=setInterval(()=>{if(roomId){if(gameId)refreshGame().catch(showError);else refreshLobby().catch(showError);}},2800);
window.addEventListener('beforeunload',()=>{if(channel)db.removeChannel(channel);if(poll)clearInterval(poll);});

// Só libera os formulários depois que todos os handlers foram registrados.
window.coupReady = true;
