const express = require('express');
const multer = require('multer');
const session = require('express-session');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const app = express();
const PORT = 3001;

// ---------- Nastavenia ----------
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));
app.use('/uploads', express.static('public/uploads'));

// Session (pre prihlásenie)
app.use(session({
    secret: '!YEAH_super_secret_key_2025',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 } // 7 dní
}));

// Upload obrázkov
const storage = multer.diskStorage({
    destination: 'public/uploads/',
    filename: (req, file, cb) => {
        const unique = crypto.randomBytes(16).toString('hex');
        cb(null, unique + path.extname(file.originalname));
    }
});
const upload = multer({ 
    storage,
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB
    fileFilter: (req, file, cb) => {
        const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
        cb(null, allowed.includes(file.mimetype));
    }
});

// ---------- Pomocné funkcie pre JSON súbory ----------
const dataPath = './data';
if (!fs.existsSync(dataPath)) fs.mkdirSync(dataPath);

function readJSON(file) {
    try {
        return JSON.parse(fs.readFileSync(`${dataPath}/${file}.json`, 'utf8'));
    } catch { return []; }
}
function writeJSON(file, data) {
    fs.writeFileSync(`${dataPath}/${file}.json`, JSON.stringify(data, null, 2));
}

// ---------- API endpointy ----------

// Registrácia
app.post('/api/register', (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Vyplň všetky polia' });
    const users = readJSON('users');
    if (users.find(u => u.username === username)) {
        return res.status(400).json({ error: 'Používateľ už existuje' });
    }
    const hash = crypto.createHash('sha256').update(password).digest('hex');
    const newUser = { id: Date.now(), username, password: hash, createdAt: new Date() };
    users.push(newUser);
    writeJSON('users', users);
    req.session.userId = newUser.id;
    res.json({ success: true, username });
});

// Prihlásenie
app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    const users = readJSON('users');
    const hash = crypto.createHash('sha256').update(password).digest('hex');
    const user = users.find(u => u.username === username && u.password === hash);
    if (!user) return res.status(401).json({ error: 'Nesprávne meno alebo heslo' });
    req.session.userId = user.id;
    res.json({ success: true, username });
});

// Odhlásenie
app.post('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
});

// Získanie aktuálneho používateľa
app.get('/api/me', (req, res) => {
    if (!req.session.userId) return res.json({ user: null });
    const users = readJSON('users');
    const user = users.find(u => u.id === req.session.userId);
    if (user) res.json({ user: { id: user.id, username: user.username } });
    else res.json({ user: null });
});

// Vytvorenie nového príspevku (text + obrázok)
app.post('/api/post', upload.single('image'), (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Neprihlásený' });
    const { text } = req.body;
    if (!text || text.trim().length === 0) return res.status(400).json({ error: 'Text je povinný' });
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;
    const newPost = {
        id: Date.now(),
        userId: req.session.userId,
        text: text.trim(),
        imageUrl,
        type: 'original',
        createdAt: new Date(),
        likesCount: 0,
        repostCount: 0
    };
    const posts = readJSON('posts');
    posts.unshift(newPost); // najnovší na začiatok
    writeJSON('posts', posts);
    res.json({ success: true, post: newPost });
});

// Repost (vytvorí nový príspevok typu repost)
app.post('/api/repost/:postId', upload.single('image'), (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Neprihlásený' });
    const posts = readJSON('posts');
    const originalPost = posts.find(p => p.id == req.params.postId);
    if (!originalPost) return res.status(404).json({ error: 'Príspevok neexistuje' });
    const { comment } = req.body; // vlastný komentár k repostu
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;
    const repost = {
        id: Date.now(),
        userId: req.session.userId,
        text: comment ? comment.trim() : '',
        imageUrl,
        type: 'repost',
        originalPostId: originalPost.id,
        createdAt: new Date(),
        likesCount: 0,
        repostCount: 0
    };
    posts.unshift(repost);
    // Zvýšime počet repostov pôvodného príspevku
    originalPost.repostCount = (originalPost.repostCount || 0) + 1;
    writeJSON('posts', posts);
    res.json({ success: true, repost });
});

// Lajk / odlajk
app.post('/api/like/:postId', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Neprihlásený' });
    const userId = req.session.userId;
    const postId = parseInt(req.params.postId);
    let likes = readJSON('likes');
    const existing = likes.find(l => l.postId === postId && l.userId === userId);
    const posts = readJSON('posts');
    const post = posts.find(p => p.id === postId);
    if (!post) return res.status(404).json({ error: 'Príspevok neexistuje' });
    if (existing) {
        // odlajk
        likes = likes.filter(l => !(l.postId === postId && l.userId === userId));
        post.likesCount--;
    } else {
        likes.push({ postId, userId });
        post.likesCount++;
    }
    writeJSON('likes', likes);
    writeJSON('posts', posts);
    res.json({ success: true, likesCount: post.likesCount });
});

// Získanie feedu (globálny – najnovšie)
app.get('/api/feed', (req, res) => {
    let posts = readJSON('posts');
    const users = readJSON('users');
    const enriched = posts.map(post => {
        const author = users.find(u => u.id === post.userId);
        let originalPost = null;
        if (post.type === 'repost' && post.originalPostId) {
            originalPost = posts.find(p => p.id === post.originalPostId);
            if (originalPost) {
                const originalAuthor = users.find(u => u.id === originalPost.userId);
                originalPost = { ...originalPost, author: originalAuthor ? originalAuthor.username : 'deleted' };
            }
        }
        return {
            ...post,
            author: author ? author.username : 'unknown',
            originalPost
        };
    });
    enriched.sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(enriched);
});

// Personalizovaný feed (na základe slov z lajknutých príspevkov)
app.get('/api/personalized', (req, res) => {
    if (!req.session.userId) return res.status(401).json({ error: 'Neprihlásený' });
    const userId = req.session.userId;
    const likes = readJSON('likes');
    const userLikes = likes.filter(l => l.userId === userId).map(l => l.postId);
    const posts = readJSON('posts');
    const users = readJSON('users');
    
    let interestWords = new Set();
    userLikes.forEach(postId => {
        const post = posts.find(p => p.id === postId);
        if (post && post.text) {
            const words = post.text.toLowerCase().split(/\s+/);
            words.forEach(w => { if (w.length > 3) interestWords.add(w); });
        }
    });
    
    const enriched = posts.map(post => {
        let score = 0;
        if (post.text) {
            const lowerText = post.text.toLowerCase();
            interestWords.forEach(word => { if (lowerText.includes(word)) score++; });
        }
        const author = users.find(u => u.id === post.userId);
        let originalPost = null;
        if (post.type === 'repost' && post.originalPostId) {
            originalPost = posts.find(p => p.id === post.originalPostId);
            if (originalPost) {
                const origAuthor = users.find(u => u.id === originalPost.userId);
                originalPost = { ...originalPost, author: origAuthor ? origAuthor.username : 'deleted' };
            }
        }
        return {
            ...post,
            author: author ? author.username : 'unknown',
            originalPost,
            relevanceScore: score
        };
    });
    enriched.sort((a,b) => {
        if (a.relevanceScore !== b.relevanceScore) return b.relevanceScore - a.relevanceScore;
        return new Date(b.createdAt) - new Date(a.createdAt);
    });
    res.json(enriched);
});

// Zistenie, či používateľ lajkol konkrétny príspevok (pre viaceré)
app.get('/api/likes/batch', (req, res) => {
    if (!req.session.userId) return res.json({});
    const userId = req.session.userId;
    const likes = readJSON('likes');
    const userLikes = likes.filter(l => l.userId === userId).map(l => l.postId);
    res.json(userLikes);
});

app.listen(PORT, () => console.log(`🔥 !YEAH beží na http://localhost:${PORT}`));
