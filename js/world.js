// Polls, mentions, channels and languages.
const NoxaWorld = (() => {
  const button = (label, run, className = 'primary') => { const b = el('button', className, label); b.type = 'button'; b.onclick = run; return b; };
  function sheet(...nodes) { $('actionList').replaceChildren(...nodes); $('actions').classList.add('open'); }
  const close = () => $('actions').classList.remove('open');
  const field = (placeholder, max) => { const i = el('input', 'field'); i.type = 'text'; i.placeholder = placeholder; i.maxLength = max; return i; };
  const current = () => chats.find(c => c.id === activeId);

  // ---------- Polls: the question is an encrypted message, a vote is an encrypted reaction ----------
  function parsePoll(text) {
    if (text[0] !== '\u0003') return null;
    try { const p = JSON.parse(text.slice(1)); return typeof p.q === 'string' && Array.isArray(p.o) && p.o.length >= 2 && p.o.length <= 6 ? p : null; }
    catch { return null; }
  }
  function drawPoll(box, chat, message, text, votes) {
    const data = parsePoll(text);
    if (!data) return;
    const title = el('strong', 'poll-q', `📊 ${data.q}`);
    const mine = votes.find(v => v.user === me.id)?.emoji;
    box.replaceChildren(title, ...data.o.map((option, i) => {
      const key = `v${i}`, count = votes.filter(v => v.emoji === key).length;
      const b = button(`${mine === key ? '◉' : '○'} ${String(option)}`, () => react(chat, message, key, mine), 'poll-option');
      b.append(el('b', '', String(count)));
      b.style.setProperty('--share', `${votes.length ? count / votes.length * 100 : 0}%`);
      return b;
    }));
  }
  function newPoll() {
    const chat = current();
    if (!chat) return;
    const question = field('Question', 200), options = [1, 2, 3, 4, 5, 6].map(n => field(`Option ${n}`, 80));
    sheet(el('h2', '', 'New poll'), question, ...options, button('Send poll', async () => {
      const q = question.value.trim(), o = options.map(x => x.value.trim()).filter(Boolean);
      if (!q || o.length < 2) return toast('Write a question and at least 2 options.');
      try { await post(chat, '\u0003' + JSON.stringify({ q, o })); close(); poll(); } catch (e) { toast(e.message); }
    }));
  }

  // ---------- Mentions: type @ in a group to pick a person ----------
  function suggest() {
    const chat = current(), bar = $('mentionBar'), found = $('input').value.match(/(^|\s)@([a-z0-9_]*)$/i);
    const list = chat?.is_group && found ? chat.others.filter(p => p.handle.startsWith(found[2].toLowerCase())).slice(0, 6) : [];
    bar.hidden = !list.length;
    bar.replaceChildren(...list.map(p => button(`@${p.handle}`, () => {
      $('input').value = $('input').value.replace(/@[a-z0-9_]*$/i, `@${p.handle} `); bar.hidden = true; $('input').focus();
    }, '')));
  }
  $('input').addEventListener('input', suggest);
  $('composer').addEventListener('submit', () => { $('mentionBar').hidden = true; });
  function mentions(box, chat) {
    if (!chat.is_group || box.childElementCount) return;
    const handles = [me, ...chat.others].map(p => p.handle);
    const parts = box.textContent.split(/(@[a-z0-9_]{3,24})/);
    if (parts.length < 2) return;
    box.replaceChildren(...parts.map(part => handles.includes(part.slice(1)) && part[0] === '@' ? el('b', part.slice(1) === me.handle ? 'mention me' : 'mention', part) : document.createTextNode(part)));
  }

  // ---------- Channels: public, one-way ----------
  const fail = e => toast(e.message);
  async function channels() {
    const search = field('Search channels', 40), list = el('div');
    sheet(el('h2', '', 'Channels'), el('p', 'center-sub', 'Public: anyone on NOXA can read them. Not end-to-end encrypted.'), button('Create a channel', create), search, list);
    const load = async () => {
      const q = search.value.trim().replace(/[*%(),]/g, '');
      try {
        const [rows, follows] = await Promise.all([api(`/rest/v1/channels?select=id,name,about,owner&order=created_at.desc&limit=50${q ? `&name=ilike.*${encodeURIComponent(q)}*` : ''}`), api('/rest/v1/channel_follows?select=channel')]);
        const followed = new Set(follows.map(f => f.channel));
        rows.sort((a, b) => followed.has(b.id) - followed.has(a.id));
        list.replaceChildren(...rows.map(c => {
          const b = button('', () => channel(c, followed.has(c.id)), 'channel-row');
          b.append(el('strong', 'no-tr', c.name), el('small', '', c.owner === me.id ? 'Yours' : followed.has(c.id) ? 'Following' : ''));
          return b;
        }));
        if (!rows.length) list.textContent = 'No channels yet.';
      } catch (e) { fail(e); }
    };
    search.oninput = load; load();
  }
  function create() {
    const name = field('Channel name', 40), about = field('What is it about?', 200);
    sheet(el('h2', '', 'Create a channel'), name, about, button('Create', async () => {
      if (name.value.trim().length < 3) return toast('The name needs at least 3 letters.');
      try { await api('/rest/v1/channels', { method: 'POST', body: { name: name.value.trim(), about: about.value.trim() } }); channels(); } catch (e) { fail(e); }
    }));
  }
  async function channel(c, following) {
    const own = c.owner === me.id, list = el('div', '', 'Loading…');
    const nodes = [button('← Channels', channels, 'text-btn'), el('h2', 'no-tr', c.name), el('p', 'center-sub no-tr', c.about)];
    if (own) {
      const text = el('textarea', 'field'); text.rows = 3; text.maxLength = 2000; text.placeholder = 'Write to your followers';
      nodes.push(text, button('Publish', async () => {
        if (!text.value.trim()) return;
        try { await api('/rest/v1/channel_posts', { method: 'POST', body: { channel: c.id, body: text.value.trim() } }); channel(c, following); } catch (e) { fail(e); }
      }), button('Delete channel', async () => {
        if (!confirm('Delete this channel and all its posts?')) return;
        try { await api(`/rest/v1/channels?id=eq.${c.id}`, { method: 'DELETE' }); channels(); } catch (e) { fail(e); }
      }, 'text-btn danger-text'));
    } else {
      nodes.push(button(following ? 'Unfollow' : 'Follow', async () => {
        try {
          if (following) await api(`/rest/v1/channel_follows?channel=eq.${c.id}&user_id=eq.${me.id}`, { method: 'DELETE' });
          else await api('/rest/v1/channel_follows', { method: 'POST', body: { channel: c.id } });
          channel(c, !following);
        } catch (e) { fail(e); }
      }), button('Report', async () => {
        if (!confirm('Report this channel as harmful?')) return;
        try { await api('/rest/v1/channel_reports', { method: 'POST', body: { channel: c.id } }); toast('Reported. Thank you.'); } catch { toast('You already reported it.'); }
      }, 'text-btn danger-text'));
    }
    sheet(...nodes, list);
    try {
      const posts = await api(`/rest/v1/channel_posts?select=id,body,created_at&channel=eq.${c.id}&order=created_at.desc&limit=50`);
      list.replaceChildren(...posts.map(p => {
        const card = el('article', 'status-card');
        card.append(el('time', '', clock(p.created_at)), el('p', 'no-tr', p.body));
        if (own) card.append(button('Delete', async () => { try { await api(`/rest/v1/channel_posts?id=eq.${p.id}`, { method: 'DELETE' }); channel(c, following); } catch (e) { fail(e); } }, 'text-btn danger-text'));
        return card;
      }));
      if (!posts.length) list.textContent = 'No posts yet.';
    } catch (e) { list.textContent = e.message; }
  }
  $('channelsBtn').onclick = channels;

  // ---------- Languages: menus and buttons only, never what people write ----------
  const LANGS = ['sw', 'fr', 'ar', 'es', 'pt', 'zh', 'hi'];
  const WORDS = `
Settings|Mipangilio|Paramètres|الإعدادات|Ajustes|Configurações|设置|सेटिंग्स
Search chats and messages|Tafuta gumzo na ujumbe|Rechercher|ابحث في المحادثات|Buscar chats y mensajes|Pesquisar conversas|搜索聊天和消息|चैट और संदेश खोजें
New chat|Gumzo jipya|Nouvelle discussion|محادثة جديدة|Nuevo chat|Nova conversa|新聊天|नई चैट
Start chat|Anza gumzo|Démarrer|ابدأ المحادثة|Iniciar chat|Iniciar conversa|开始聊天|चैट शुरू करें
New group|Kikundi kipya|Nouveau groupe|مجموعة جديدة|Nuevo grupo|Novo grupo|新建群组|नया समूह
Create group|Unda kikundi|Créer le groupe|إنشاء مجموعة|Crear grupo|Criar grupo|创建群组|समूह बनाएँ
◎ Status|◎ Hali|◎ Statut|◎ الحالة|◎ Estado|◎ Status|◎ 动态|◎ स्टेटस
Status|Hali|Statut|الحالة|Estado|Status|动态|स्टेटस
Post status|Chapisha hali|Publier|نشر الحالة|Publicar estado|Publicar status|发布动态|स्टेटस डालें
📣 Channels|📣 Vituo|📣 Chaînes|📣 القنوات|📣 Canales|📣 Canais|📣 频道|📣 चैनल
Channels|Vituo|Chaînes|القنوات|Canales|Canais|频道|चैनल
Create a channel|Unda kituo|Créer une chaîne|إنشاء قناة|Crear un canal|Criar um canal|创建频道|चैनल बनाएँ
Follow|Fuata|Suivre|متابعة|Seguir|Seguir|关注|फ़ॉलो करें
Unfollow|Acha kufuata|Ne plus suivre|إلغاء المتابعة|Dejar de seguir|Deixar de seguir|取消关注|अनफ़ॉलो करें
Report|Ripoti|Signaler|إبلاغ|Denunciar|Denunciar|举报|रिपोर्ट करें
Publish|Chapisha|Publier|نشر|Publicar|Publicar|发布|प्रकाशित करें
Pin|Bandika|Épingler|تثبيت|Fijar|Fixar|置顶|पिन करें
Safety|Usalama|Sécurité|الأمان|Seguridad|Segurança|安全|सुरक्षा
Members|Wanachama|Membres|الأعضاء|Miembros|Membros|成员|सदस्य
Block|Zuia|Bloquer|حظر|Bloquear|Bloquear|屏蔽|ब्लॉक
Unblock|Ondoa zuio|Débloquer|إلغاء الحظر|Desbloquear|Desbloquear|取消屏蔽|अनब्लॉक
Leave|Ondoka|Quitter|مغادرة|Salir|Sair|退出|छोड़ें
Mode|Mwonekano|Mode|الوضع|Modo|Modo|模式|मोड
Dark|Giza|Sombre|داكن|Oscuro|Escuro|深色|गहरा
Light|Mwangaza|Clair|فاتح|Claro|Claro|浅色|हल्का
Chat text size|Ukubwa wa maandishi|Taille du texte|حجم الخط|Tamaño del texto|Tamanho do texto|字体大小|अक्षर का आकार
Chat font|Aina ya maandishi|Police|نوع الخط|Fuente|Fonte|字体|फ़ॉन्ट
Chat background|Mandhari ya gumzo|Fond d'écran|خلفية المحادثة|Fondo del chat|Fundo da conversa|聊天背景|चैट पृष्ठभूमि
Language|Lugha|Langue|اللغة|Idioma|Idioma|语言|भाषा
Profile photo|Picha ya wasifu|Photo de profil|صورة الملف|Foto de perfil|Foto de perfil|头像|प्रोफ़ाइल फ़ोटो
Choose|Chagua|Choisir|اختيار|Elegir|Escolher|选择|चुनें
Remove|Ondoa|Retirer|إزالة|Quitar|Remover|移除|हटाएँ
Add|Ongeza|Ajouter|إضافة|Añadir|Adicionar|添加|जोड़ें
Notifications|Arifa|Notifications|الإشعارات|Notificaciones|Notificações|通知|सूचनाएँ
Turn on|Washa|Activer|تشغيل|Activar|Ativar|开启|चालू करें
Turn off|Zima|Désactiver|إيقاف|Desactivar|Desativar|关闭|बंद करें
App lock|Kufuli ya programu|Verrouillage|قفل التطبيق|Bloqueo de app|Bloqueio do app|应用锁|ऐप लॉक
Sign out|Ondoka kwenye akaunti|Se déconnecter|تسجيل الخروج|Cerrar sesión|Terminar sessão|退出登录|साइन आउट
Delete account|Futa akaunti|Supprimer le compte|حذف الحساب|Eliminar cuenta|Excluir conta|删除账号|खाता हटाएँ
Delete|Futa|Supprimer|حذف|Eliminar|Excluir|删除|हटाएँ
Message|Andika ujumbe wa siri…|Écrivez un message privé…|اكتب رسالة خاصة…|Escribe un mensaje privado…|Escreva uma mensagem privada…|输入私密消息…|निजी संदेश लिखें…
↩ Reply|↩ Jibu|↩ Répondre|↩ رد|↩ Responder|↩ Responder|↩ 回复|↩ जवाब दें
↪ Forward|↪ Sambaza|↪ Transférer|↪ إعادة توجيه|↪ Reenviar|↪ Encaminhar|↪ 转发|↪ आगे भेजें
✎ Edit|✎ Hariri|✎ Modifier|✎ تعديل|✎ Editar|✎ Editar|✎ 编辑|✎ संपादित करें
🗑 Delete for everyone|🗑 Futa kwa wote|🗑 Supprimer pour tous|🗑 حذف لدى الجميع|🗑 Eliminar para todos|🗑 Apagar para todos|🗑 为所有人删除|🗑 सबके लिए हटाएँ
📍 Share my location|📍 Tuma mahali nilipo|📍 Partager ma position|📍 مشاركة موقعي|📍 Compartir ubicación|📍 Partilhar localização|📍 发送位置|📍 मेरी लोकेशन भेजें
📊 Create a poll|📊 Unda kura|📊 Créer un sondage|📊 إنشاء استطلاع|📊 Crear encuesta|📊 Criar enquete|📊 发起投票|📊 पोल बनाएँ
Mute|Zima sauti|Couper le micro|كتم|Silenciar|Silenciar|静音|म्यूट
Answer|Pokea|Répondre|رد|Contestar|Atender|接听|उठाएँ
Decline|Kataa|Refuser|رفض|Rechazar|Recusar|拒绝|अस्वीकार करें
End|Maliza|Terminer|إنهاء|Finalizar|Encerrar|挂断|समाप्त करें
Save profile|Hifadhi wasifu|Enregistrer|حفظ الملف|Guardar perfil|Salvar perfil|保存资料|प्रोफ़ाइल सहेजें
About|Kuhusu|À propos|نبذة|Info|Sobre|简介|परिचय
Welcome back.|Karibu tena.|Bon retour.|مرحبًا بعودتك.|Bienvenido de nuevo.|Bem-vindo de volta.|欢迎回来。|वापसी पर स्वागत है।
Username|Jina la mtumiaji|Nom d'utilisateur|اسم المستخدم|Usuario|Nome de usuário|用户名|यूज़रनेम
Password|Nenosiri|Mot de passe|كلمة المرور|Contraseña|Senha|密码|पासवर्ड
Welcome to NOXA|Karibu NOXA|Bienvenue sur NOXA|مرحبًا بك في NOXA|Te damos la bienvenida a NOXA|Boas-vindas ao NOXA|欢迎使用 NOXA|NOXA में आपका स्वागत है
Simple, private messaging for you and the people you care about.|Ujumbe rahisi na wa faragha kwako na unaowajali.|Une messagerie simple et privée pour vous et vos proches.|مراسلة بسيطة وخاصة لك ولمن تحب.|Mensajería simple y privada para ti y los tuyos.|Mensagens simples e privadas para você e quem você ama.|简单私密的聊天，属于你和你在乎的人。|आपके और आपके अपनों के लिए सरल, निजी संदेश।
Your messages are end-to-end encrypted.|Ujumbe wako umesimbwa mwanzo hadi mwisho.|Vos messages sont chiffrés de bout en bout.|رسائلك مشفّرة من طرف إلى طرف.|Tus mensajes están cifrados de extremo a extremo.|Suas mensagens são criptografadas de ponta a ponta.|你的消息经过端到端加密。|आपके संदेश एंड-टू-एंड एन्क्रिप्टेड हैं।
I have an account|Nina akaunti|J'ai un compte|لدي حساب|Ya tengo una cuenta|Já tenho uma conta|我已有账户|मेरा खाता है
Chats|Soga|Discussions|الدردشات|Chats|Conversas|聊天|चैट
Me|Mimi|Moi|أنا|Yo|Eu|我|मैं
Sign in|Ingia|Se connecter|تسجيل الدخول|Iniciar sesión|Entrar|登录|साइन इन`;
  const lang = store.get('noxa-lang') || 'en', column = LANGS.indexOf(lang) + 1;
  const table = new Map(WORDS.trim().split('\n').map(line => { const w = line.split('|'); return [w[0], w[column]]; }));
  const SKIP = '.bubble,.stack,.meta,.no-tr,#headName,#pName,#pAbout,#myName,.status-card p,.status-card strong,.tile,#replyText,textarea';
  function translate(node) {
    if (node.nodeType === 3) {
      const found = table.get(node.nodeValue.trim());
      if (found && !node.parentElement?.closest(SKIP)) node.nodeValue = node.nodeValue.replace(node.nodeValue.trim(), found);
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.placeholder && table.has(node.placeholder)) node.placeholder = table.get(node.placeholder);
    node.childNodes.forEach(translate);
  }
  const picker = $('look-lang');
  picker.value = lang;
  picker.onchange = () => { store.set('noxa-lang', picker.value); location.reload(); };
  if (column) {
    document.documentElement.lang = lang;
    translate(document.body);
    new MutationObserver(changes => changes.forEach(c => c.addedNodes.forEach(translate))).observe(document.body, { childList: true, subtree: true });
  }
  return { parsePoll, drawPoll, newPoll, mentions };
})();
