<?php
// Serve the worker at application scope, including subdirectory installations.
if (($_SERVER['QUERY_STRING'] ?? '') === 'worker') {
    header('Content-Type: application/javascript; charset=utf-8');
    header('Cache-Control: no-cache');
    readfile(__DIR__ . '/assets/worker.js');
    exit;
}
$secureSession = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
session_set_cookie_params([
    'httponly' => true,
    'secure' => $secureSession,
    'samesite' => 'Lax',
]);

header("Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' http://127.0.0.1:* http://localhost:*; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: strict-origin-when-cross-origin');
header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
$authority = rtrim(trim((string)getenv('PROJECT_HUB_AUTHORITY')), '/');
if ($authority !== '') {
    require __DIR__ . '/authority.php';
    goto renderInterface;
}
session_start();
$csrfToken = $_SESSION['csrf_token'] ??= bin2hex(random_bytes(32));
$dbDir = __DIR__ . '/data'; if (!is_dir($dbDir)) mkdir($dbDir, 0775, true);
$db = new PDO('sqlite:' . $dbDir . '/projects.sqlite'); $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION); $db->exec('PRAGMA foreign_keys=ON');
// Migrazione non-breaking: le tabelle agent_* diventano relay_*. I nomi legacy
// continuano a funzionare via alias API; i dati vengono rinominati una volta sola.
foreach(['agent_tokens'=>'relay_tokens','agent_reports'=>'relay_reports','agent_updates'=>'relay_updates'] as $legacyTable=>$canonicalTable){
    $hasLegacy=(bool)$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=".$db->quote($legacyTable))->fetchColumn();
    $hasCanonical=(bool)$db->query("SELECT 1 FROM sqlite_master WHERE type='table' AND name=".$db->quote($canonicalTable))->fetchColumn();
    if($hasLegacy&&!$hasCanonical)$db->exec("ALTER TABLE $legacyTable RENAME TO $canonicalTable");
}
$db->exec("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT DEFAULT '', status TEXT DEFAULT 'active', provider TEXT DEFAULT 'GitHub', repo_url TEXT DEFAULT '', last_commit TEXT DEFAULT '', commit_date TEXT DEFAULT '', default_branch TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, user_id INTEGER);
CREATE TABLE IF NOT EXISTS computers (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(user_id,name), FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS locations (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, computer_id INTEGER, computer TEXT DEFAULT '', folder TEXT NOT NULL, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY(computer_id) REFERENCES computers(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS project_links (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, label TEXT NOT NULL DEFAULT '', url TEXT NOT NULL, favicon_url TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL, done INTEGER DEFAULT 0, due_date TEXT DEFAULT '', priority TEXT NOT NULL DEFAULT 'medium', FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS documents (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, title TEXT NOT NULL, created_by INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS document_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, document_id INTEGER NOT NULL, rev INTEGER NOT NULL, hash TEXT NOT NULL, content TEXT NOT NULL, author_id INTEGER, author_name TEXT NOT NULL DEFAULT '', tag TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(document_id,rev), FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS project_members (project_id INTEGER NOT NULL, user_id INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'viewer', created_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project_id,user_id), FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, project_id INTEGER, message TEXT NOT NULL, read_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS relay_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT, computer_id INTEGER NOT NULL, user_id INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT DEFAULT CURRENT_TIMESTAMP, last_used_at TEXT, revoked_at TEXT, FOREIGN KEY(computer_id) REFERENCES computers(id) ON DELETE CASCADE, FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS relay_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, computer_id INTEGER NOT NULL, user_id INTEGER NOT NULL, kind TEXT NOT NULL, path TEXT, payload TEXT NOT NULL, observed_at TEXT, received_at TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(computer_id) REFERENCES computers(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);");
$db->exec("INSERT OR IGNORE INTO schema_versions(version) VALUES(1)");
$db->exec("CREATE TABLE IF NOT EXISTS login_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, ip TEXT NOT NULL, email TEXT NOT NULL, attempted_at TEXT DEFAULT CURRENT_TIMESTAMP)");
// Keep a small rolling set of SQLite snapshots. Backups are best-effort and never block startup.
$backupDir=$dbDir.'/backups';if(!is_dir($backupDir))@mkdir($backupDir,0775,true);$today=$backupDir.'/projects-'.date('Y-m-d').'.sqlite';if(!is_file($today)&&is_dir($backupDir)){try{$db->exec('VACUUM INTO '. $db->quote($today));}catch(Throwable $e){}}$backups=glob($backupDir.'/projects-*.sqlite')?:[];rsort($backups);foreach(array_slice($backups,14) as $old)@unlink($old);
$gitRoots=array_values(array_filter(array_map('realpath',array_map('trim',explode(',',(string)getenv('PROJECT_GIT_ROOTS'))))));
$gitServiceUrl=rtrim(trim((string)getenv('GIT_SERVICE_URL')),'/');
$gitServiceToken=trim((string)getenv('GIT_SERVICE_TOKEN'));
function validGitPath($path){global $gitRoots;$real=realpath(trim((string)$path));if(!$real||!is_dir($real.'/.git')||!$gitRoots)return null;foreach($gitRoots as $root){if($real===$root||str_starts_with($real,$root.DIRECTORY_SEPARATOR))return $real;}return null;}
function gitServiceRequest($endpoint,$path){
    global $gitServiceUrl,$gitServiceToken;
    if(!$gitServiceUrl)throw new RuntimeException('Servizio Git locale non configurato');
    if(!$gitServiceToken)throw new RuntimeException('Token del servizio Git locale non configurato');
    $ch=curl_init($gitServiceUrl.'/'.ltrim($endpoint,'/'));
    $body=json_encode(['path'=>(string)$path],JSON_THROW_ON_ERROR);
    curl_setopt_array($ch,[CURLOPT_POST=>true,CURLOPT_POSTFIELDS=>$body,CURLOPT_RETURNTRANSFER=>true,CURLOPT_CONNECTTIMEOUT=>2,CURLOPT_TIMEOUT=>10,CURLOPT_HTTPHEADER=>['Accept: application/json','Content-Type: application/json','Authorization: Bearer '.$gitServiceToken]]);
    $response=curl_exec($ch);$status=(int)curl_getinfo($ch,CURLINFO_HTTP_CODE);$error=curl_error($ch);curl_close($ch);
    if($response===false||$status<200||$status>=300)throw new RuntimeException($error?:'Servizio Git locale HTTP '.$status);
    $data=json_decode((string)$response,true);if(!is_array($data))throw new RuntimeException('Risposta del servizio Git non valida');
    if(!empty($data['error']))throw new RuntimeException((string)$data['error']);
    return $data;
}
function githubRepo($url){
    $parsed=parse_url(trim((string)$url));
    if(strtolower((string)($parsed['host']??''))!=='github.com')return null;
    $parts=array_values(array_filter(explode('/',trim((string)($parsed['path']??''),'/')),fn($part)=>$part!==''));
    if(count($parts)!==2)return null;
    $repo=preg_replace('/\.git$/i','',$parts[1]);
    if(!preg_match('/^[A-Za-z0-9_.-]+$/',$parts[0])||!preg_match('/^[A-Za-z0-9_.-]+$/',$repo))return null;
    return ['owner'=>$parts[0],'repo'=>$repo,'url'=>'https://github.com/'.$parts[0].'/'.$repo];
}
function githubRequest($url,$useToken=false){
    $ch=curl_init($url);$headers=['Accept: application/vnd.github+json','User-Agent: Project-Hub'];
    $token=$useToken?trim((string)getenv('GITHUB_TOKEN')):'';if($token)$headers[]='Authorization: Bearer '.$token;
    curl_setopt_array($ch,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_FOLLOWLOCATION=>false,CURLOPT_CONNECTTIMEOUT=>4,CURLOPT_TIMEOUT=>8,CURLOPT_HTTPHEADER=>$headers]);
    $body=curl_exec($ch);$status=(int)curl_getinfo($ch,CURLINFO_HTTP_CODE);$error=curl_error($ch);curl_close($ch);
    if($body===false||$status<200||$status>=300)throw new RuntimeException($error?:'GitHub ha restituito HTTP '.$status);
    $data=json_decode((string)$body,true);if(!is_array($data))throw new RuntimeException('Risposta GitHub non valida');return $data;
}
function integrationUserAllowed($variable,$user){
    $allowed=array_filter(array_map(fn($email)=>strtolower(trim($email)),explode(',',(string)getenv($variable))));
    return !empty($user['id']) && in_array((string)(int)$user['id'],$allowed,true);
}
function githubInfo($url,$user){
    $repo=githubRepo($url);if(!$repo)throw new RuntimeException('Inserisci un URL repository GitHub valido');
    $allowed=array_filter(array_map('trim',explode(',',(string)getenv('GITHUB_TOKEN_OWNERS'))));
    $useToken=integrationUserAllowed('GITHUB_TOKEN_USERS',$user)&&$allowed!==[]&&in_array(strtolower($repo['owner']),array_map('strtolower',$allowed),true);
    $base='https://api.github.com/repos/'.rawurlencode($repo['owner']).'/'.rawurlencode($repo['repo']);$metadata=githubRequest($base,$useToken);$branch=$metadata['default_branch']??'main';
    $commits=githubRequest($base.'/commits?sha='.rawurlencode($branch).'&per_page=1',$useToken);$commit=$commits[0]??[];$commitData=$commit['commit']??[];$author=$commitData['author']??[];
    return ['repo_url'=>$repo['url'],'name'=>$metadata['name']??$repo['repo'],'description'=>$metadata['description']??'','last_commit'=>trim(explode("\n",(string)($commitData['message']??''))[0]),'commit_date'=>$author['date']??($metadata['pushed_at']??''),'branch'=>$branch,'private'=>!empty($metadata['private'])];
}
function projectLink($rawUrl){
    $url=trim((string)$rawUrl);$parts=parse_url($url);
    if(strlen($url)>2048||!filter_var($url,FILTER_VALIDATE_URL)||!in_array(strtolower((string)($parts['scheme']??'')),['http','https'],true)||empty($parts['host'])||isset($parts['user'])||isset($parts['pass']))return null;
    $scheme=strtolower((string)$parts['scheme']);$host=(string)$parts['host'];$port=isset($parts['port'])?':'.(int)$parts['port']:'';$origin=$scheme.'://'.$host.$port;
    return ['url'=>$url,'favicon_url'=>$origin.'/favicon.ico','host'=>$host];
}
// Migrate older databases that predate multi-user support.
$cols=$db->query("PRAGMA table_info(projects)")->fetchAll(PDO::FETCH_ASSOC);$names=array_column($cols,'name');if(!in_array('user_id',$names))$db->exec('ALTER TABLE projects ADD COLUMN user_id INTEGER');if(!in_array('default_branch',$names))$db->exec("ALTER TABLE projects ADD COLUMN default_branch TEXT DEFAULT ''");
$locationCols=$db->query("PRAGMA table_info(locations)")->fetchAll(PDO::FETCH_ASSOC);$locationNames=array_column($locationCols,'name');if(!in_array('computer_id',$locationNames))$db->exec('ALTER TABLE locations ADD COLUMN computer_id INTEGER');if(!in_array('port',$locationNames))$db->exec('ALTER TABLE locations ADD COLUMN port INTEGER');
$computerCols=$db->query("PRAGMA table_info(computers)")->fetchAll(PDO::FETCH_ASSOC);$computerNames=array_column($computerCols,'name');if(!in_array('last_seen_at',$computerNames))$db->exec('ALTER TABLE computers ADD COLUMN last_seen_at TEXT');
$reportCols=$db->query("PRAGMA table_info(relay_reports)")->fetchAll(PDO::FETCH_ASSOC);$reportNames=array_column($reportCols,'name');if(!in_array('path',$reportNames))$db->exec('ALTER TABLE relay_reports ADD COLUMN path TEXT');
$taskCols=$db->query("PRAGMA table_info(tasks)")->fetchAll(PDO::FETCH_ASSOC);$taskNames=array_column($taskCols,'name');if(!in_array('due_date',$taskNames))$db->exec("ALTER TABLE tasks ADD COLUMN due_date TEXT DEFAULT ''");if(!in_array('priority',$taskNames))$db->exec("ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium'");
$adminCols=$db->query("PRAGMA table_info(users)")->fetchAll(PDO::FETCH_ASSOC);$adminNames=array_column($adminCols,'name');
if(!in_array('is_admin',$adminNames))$db->exec("ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0");
if(!in_array('disabled',$adminNames))$db->exec("ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
$userCols=$db->query("PRAGMA table_info(users)")->fetchAll(PDO::FETCH_ASSOC);$userNames=array_column($userCols,'name');if(!in_array('oidc_issuer',$userNames))$db->exec("ALTER TABLE users ADD COLUMN oidc_issuer TEXT DEFAULT ''");if(!in_array('oidc_sub',$userNames))$db->exec("ALTER TABLE users ADD COLUMN oidc_sub TEXT DEFAULT ''");
// Migrate the original single-user database and provide a local account.
$hasUser=(int)$db->query('SELECT COUNT(*) FROM users')->fetchColumn();
if(!$hasUser){$bootstrapPassword=bin2hex(random_bytes(12));$s=$db->prepare('INSERT INTO users(name,email,password) VALUES(?,?,?)');$s->execute(['Samuele','samuele@localhost',password_hash($bootstrapPassword,PASSWORD_DEFAULT)]);$uid=(int)$db->lastInsertId();$db->prepare('UPDATE projects SET user_id=? WHERE user_id IS NULL')->execute([$uid]);error_log('Project Hub: account iniziale creato — email samuele@localhost, password temporanea: '.$bootstrapPassword.' (cambiarla dopo il primo accesso)');}
$uid=(int)$db->query('SELECT id FROM users ORDER BY id LIMIT 1')->fetchColumn();
// Optional Authentik/OIDC login. It is enabled only when all environment variables exist.
$oidcIssuer=rtrim((string)getenv('AUTHENTIK_ISSUER'),'/');$oidcClient=(string)getenv('AUTHENTIK_CLIENT_ID');$oidcSecret=(string)getenv('AUTHENTIK_CLIENT_SECRET');$oidcRedirect=(string)(getenv('AUTHENTIK_REDIRECT_URI')?:((isset($_SERVER['HTTPS'])?'https':'http').'://'.($_SERVER['HTTP_HOST']??'localhost').'/index.php?oidc_callback=1'));
if(isset($_GET['oidc'])&&$oidcIssuer&&$oidcClient&&$oidcSecret){$dis=json_decode((string)@file_get_contents($oidcIssuer.'/.well-known/openid-configuration'),true);if(!empty($dis['authorization_endpoint'])){$_SESSION['oidc_state']=bin2hex(random_bytes(16));header('Location: '.$dis['authorization_endpoint'].'?'.http_build_query(['client_id'=>$oidcClient,'redirect_uri'=>$oidcRedirect,'response_type'=>'code','scope'=>'openid profile email','state'=>$_SESSION['oidc_state']]));exit;}}
if(isset($_GET['oidc_callback'])&&$oidcIssuer&&$oidcClient&&$oidcSecret&&hash_equals($_SESSION['oidc_state']??'',$_GET['state']??'')){ $dis=json_decode((string)@file_get_contents($oidcIssuer.'/.well-known/openid-configuration'),true);$ch=curl_init($dis['token_endpoint']??'');curl_setopt_array($ch,[CURLOPT_POST=>1,CURLOPT_RETURNTRANSFER=>1,CURLOPT_POSTFIELDS=>http_build_query(['grant_type'=>'authorization_code','code'=>$_GET['code']??'','redirect_uri'=>$oidcRedirect,'client_id'=>$oidcClient,'client_secret'=>$oidcSecret])]);$tok=json_decode((string)curl_exec($ch),true);curl_close($ch);$ch=curl_init($dis['userinfo_endpoint']??'');curl_setopt_array($ch,[CURLOPT_RETURNTRANSFER=>1,CURLOPT_HTTPHEADER=>['Authorization: Bearer '.($tok['access_token']??'')]]);$info=json_decode((string)curl_exec($ch),true);curl_close($ch);$oidcSub=trim((string)($info['sub']??''));$oidcEmail=strtolower(trim((string)($info['email']??'')));$oidcVerified=isset($info['email_verified'])&&$info['email_verified']!==false&&$info['email_verified']!=='false'&&$info['email_verified']!=='0'&&$info['email_verified']!=='';if($oidcSub&&$oidcEmail&&$oidcVerified){$s=$db->prepare('SELECT id FROM users WHERE oidc_issuer=? AND oidc_sub=?');$s->execute([$oidcIssuer,$oidcSub]);$id=$s->fetchColumn();if(!$id){$s=$db->prepare('SELECT id,oidc_issuer FROM users WHERE email=?');$s->execute([$oidcEmail]);$existing=$s->fetch(PDO::FETCH_ASSOC);if($existing){unset($_SESSION['oidc_state']);header('Location: index.php?auth_error='.rawurlencode('Esiste già un account locale con questa email. Accedi con la password o chiedi all\'amministratore di collegare l\'identità OIDC.'));exit;}}if(!$id){$s=$db->prepare('INSERT INTO users(name,email,password,oidc_issuer,oidc_sub) VALUES(?,?,?,?,?)');$s->execute([$info['name']??$info['preferred_username']??$oidcEmail,$oidcEmail,password_hash(bin2hex(random_bytes(24)),PASSWORD_DEFAULT),$oidcIssuer,$oidcSub]);$id=$db->lastInsertId();}session_regenerate_id(true);$_SESSION['user_id']=(int)$id;$_SESSION['csrf_token']=bin2hex(random_bytes(32));$csrfToken=$_SESSION['csrf_token'];unset($_SESSION['oidc_state']);header('Location: index.php');exit;}unset($_SESSION['oidc_state']);header('Location: index.php?auth_error='.rawurlencode('Accesso OIDC non riuscito o email non verificata dal provider'));exit;}
// Migrate old free-form computer names into the normalized computer table.
$oldLocations=$db->query("SELECT DISTINCT computer FROM locations WHERE computer_id IS NULL AND TRIM(computer)<>''")->fetchAll(PDO::FETCH_COLUMN);
foreach($oldLocations as $computer){$s=$db->prepare('INSERT OR IGNORE INTO computers(user_id,name) VALUES(?,?)');$s->execute([$uid,$computer]);$s=$db->prepare('UPDATE locations SET computer_id=(SELECT id FROM computers WHERE user_id=? AND name=?) WHERE computer=? AND computer_id IS NULL');$s->execute([$uid,$computer,$computer]);}
if((int)$db->query('SELECT COUNT(*) FROM projects')->fetchColumn()===0){$q=$db->prepare('INSERT INTO projects(name,description,status,provider,repo_url,last_commit,commit_date,user_id) VALUES(?,?,?,?,?,?,?,?)');$q->execute(['Atlas Dashboard','Monitoraggio e analisi dei tuoi progetti.','active','GitHub','https://github.com/samuele/atlas-dashboard','feat: add project overview','2024-06-14',$uid]);$q->execute(['Casa nuova','Checklist e appunti per il prossimo trasloco.','active','Gitea','https://gitea.local/samuele/casa-nuova','fix: mobile layout','2024-06-12',$uid]);$q->execute(['API Playground','Esperimenti con API e integrazioni.','paused','GitHub','https://github.com/samuele/api-playground','chore: update dependencies','2024-05-28',$uid]);} function json($x,$status=200){http_response_code($status);header('Content-Type: application/json'); echo json_encode($x); exit;}
function body(){return json_decode(file_get_contents('php://input'),true) ?: $_POST;}
function requireCsrf(){global $csrfToken;$received=$_SERVER['HTTP_X_CSRF_TOKEN']??'';if(!$received||!hash_equals($csrfToken,$received))json(['error'=>'Token di sicurezza non valido','csrf'=>true]);}
function user(){global $db; if(empty($_SESSION['user_id'])) return null; $s=$db->prepare('SELECT id,name,email,is_admin FROM users WHERE id=? AND disabled=0');$s->execute([$_SESSION['user_id']]);return $s->fetch(PDO::FETCH_ASSOC) ?: null;}
function auth(){ $u=user(); if(!$u) json(['error'=>'Autenticazione richiesta','auth'=>false]); return $u; }
$db->exec("CREATE TABLE IF NOT EXISTS project_activity(project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, activity_at TEXT NOT NULL)");
foreach (['tasks','locations','project_links','documents'] as $table) {
    foreach (['INSERT','UPDATE','DELETE'] as $op) {
        $row = $op === 'DELETE' ? 'OLD' : 'NEW';
        $db->exec("CREATE TRIGGER IF NOT EXISTS activity_{$table}_{$op} AFTER $op ON $table
            WHEN EXISTS(SELECT 1 FROM projects WHERE id=$row.project_id)
            BEGIN INSERT OR REPLACE INTO project_activity VALUES ($row.project_id,CURRENT_TIMESTAMP); END");
    }
}
$db->exec("CREATE TABLE IF NOT EXISTS relay_updates (computer_id INTEGER PRIMARY KEY REFERENCES computers(id) ON DELETE CASCADE, requested_at INTEGER NOT NULL, picked_at INTEGER)");
$updateCols=$db->query("PRAGMA table_info(relay_updates)")->fetchAll(PDO::FETCH_ASSOC);if(!in_array('picked_at',array_column($updateCols,'name')))$db->exec('ALTER TABLE relay_updates ADD COLUMN picked_at INTEGER');
// Consuma il comando di aggiornamento una sola volta: picked_at è la conferma
// di ricezione, registrata nell'istante esatto in cui il relay lo riceve.
function consumeUpdateCommand($db,$computerId){
    $db->prepare('DELETE FROM relay_updates WHERE computer_id=? AND requested_at<?')->execute([$computerId,time()-86400]);
    $st=$db->prepare('UPDATE relay_updates SET picked_at=? WHERE computer_id=? AND picked_at IS NULL');
    $st->execute([time(),$computerId]);
    return $st->rowCount()>0;
}
function validExposablePath($path){
    $path=trim((string)$path);
    if($path===''||strlen($path)>4096||preg_match('/[\x00-\x1F\x7F]/',$path))return false;
    $windows=strlen($path)>2&&ctype_alpha($path[0])&&$path[1]===':'&&in_array($path[2],['/', '\\'],true);
    return str_starts_with($path,'/')||str_starts_with($path,'~/')||$windows;
}
function relayExposurePaths($db,$computerId,$uid){
    $s=$db->prepare("SELECT DISTINCT TRIM(l.folder) AS folder FROM locations l JOIN projects p ON p.id=l.project_id JOIN computers c ON c.id=l.computer_id WHERE l.computer_id=? AND c.user_id=? AND TRIM(l.folder)<>'' AND (p.user_id=? OR EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.user_id=?)) ORDER BY folder LIMIT 200");
    $s->execute([(int)$computerId,(int)$uid,(int)$uid,(int)$uid]);
    $paths=[];
    foreach($s->fetchAll(PDO::FETCH_COLUMN) as $folder){
        $folder=trim((string)$folder);
        if(validExposablePath($folder)&&!in_array($folder,$paths,true))$paths[]=$folder;
    }
    return $paths;
}
function projectRole($id,$uid){global $db;$s=$db->prepare('SELECT CASE WHEN user_id=? THEN "owner" ELSE (SELECT role FROM project_members WHERE project_id=projects.id AND user_id=?) END FROM projects WHERE id=?');$s->execute([$uid,$uid,(int)$id]);return $s->fetchColumn()?:null;}
function requireProject($id,$uid,$write=false){$role=projectRole($id,$uid);if(!$role||($write&&!in_array($role,['owner','editor'],true)))json(['error'=>'Non autorizzato']);return $role;}
function event($uid,$pid,$message){global $db;$s=$db->prepare('INSERT INTO notifications(user_id,project_id,message) SELECT user_id,?,? FROM (SELECT user_id FROM projects WHERE id=? UNION SELECT user_id FROM project_members WHERE project_id=?) WHERE user_id<>?');$s->execute([$pid,$message,$pid,$pid,$uid]);}
// Endpoint pubblici dei relay: autenticazione via Bearer token, non via sessione.
$relayAliases=['agent-report'=>'relay-report','agent-state'=>'relay-state','agent-version'=>'relay-version','agent-tokens'=>'relay-tokens','agent-token-create'=>'relay-token-create','agent-token-revoke'=>'relay-token-revoke','agent-update'=>'relay-update','agent-source'=>'relay-source','agent-install'=>'relay-install','agent-kit'=>'relay-kit'];
if(isset($_GET['api'])){$a=$_GET['api'];$a=$relayAliases[$a]??$a;$in=body();
 if($a==='oidc-config'){json(['enabled'=>(bool)($oidcIssuer&&$oidcClient&&$oidcSecret)]);}
 if($a==='backup-status'){auth();json(['enabled'=>is_dir($backupDir),'latest'=>basename((string)(glob($backupDir.'/projects-*.sqlite')[0]??''))]);}
 if($a==='session'){json(['user'=>user(),'csrf'=>$csrfToken]);}
 if($a==='login'){ requireCsrf();$loginEmail=strtolower(trim($in['email']??''));$loginIp=(string)($_SERVER['REMOTE_ADDR']??'');$db->exec("DELETE FROM login_attempts WHERE attempted_at < datetime('now','-1 day')");$st=$db->prepare("SELECT COUNT(*) FROM login_attempts WHERE ip=? AND email=? AND attempted_at > datetime('now','-15 minutes')");$st->execute([$loginIp,$loginEmail]);if((int)$st->fetchColumn()>=8)json(['error'=>'Troppi tentativi di accesso. Riprova tra qualche minuto.'],429);$st=$db->prepare("SELECT COUNT(*) FROM login_attempts WHERE ip=? AND attempted_at > datetime('now','-15 minutes')");$st->execute([$loginIp]);if((int)$st->fetchColumn()>=100)json(['error'=>'Troppi tentativi di accesso. Riprova tra qualche minuto.'],429);$s=$db->prepare('SELECT * FROM users WHERE email=?');$s->execute([$loginEmail]);$u=$s->fetch(PDO::FETCH_ASSOC);if(!$u||!empty($u['disabled'])||!password_verify($in['password']??'',$u['password'])){$db->prepare('INSERT INTO login_attempts(ip,email) VALUES(?,?)')->execute([$loginIp,$loginEmail]);json(['error'=>'Email o password non validi']);}$db->prepare('DELETE FROM login_attempts WHERE ip=? AND email=?')->execute([$loginIp,$loginEmail]);session_regenerate_id(true);$_SESSION['user_id']=$u['id'];$_SESSION['csrf_token']=bin2hex(random_bytes(32));$csrfToken=$_SESSION['csrf_token'];json(['ok'=>1,'user'=>user(),'csrf'=>$csrfToken]); }
 if($a==='register'){ requireCsrf();if(!in_array(strtolower(trim((string)getenv('ALLOW_REGISTRATION'))),['1','true','yes','on'],true))json(['error'=>'La registrazione è disabilitata'],403);$name=trim($in['name']??'');$email=strtolower(trim($in['email']??''));$pass=$in['password']??'';if(!$name||!filter_var($email,FILTER_VALIDATE_EMAIL)||strlen($pass)<8)json(['error'=>'Inserisci nome, email valida e password di almeno 8 caratteri']);try{$s=$db->prepare('INSERT INTO users(name,email,password) VALUES(?,?,?)');$s->execute([$name,$email,password_hash($pass,PASSWORD_DEFAULT)]);session_regenerate_id(true);$_SESSION['user_id']=$db->lastInsertId();$_SESSION['csrf_token']=bin2hex(random_bytes(32));$csrfToken=$_SESSION['csrf_token'];json(['ok'=>1,'user'=>user(),'csrf'=>$csrfToken]);}catch(Exception $e){json(['error'=>'Questa email è già registrata']);}}
 if($a==='logout'){if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);requireCsrf();session_destroy();json(['ok'=>1]);}
 // Endpoint pubblici dei relay: autenticazione via Bearer token, non via sessione.
 if($a==='relay-report'){if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);$hdr=(string)($_SERVER['HTTP_AUTHORIZATION']??($_SERVER['REDIRECT_HTTP_AUTHORIZATION']??''));if($hdr===''&&function_exists('apache_request_headers')){foreach(apache_request_headers()as $hk=>$hv){if(strtolower((string)$hk)==='authorization'){$hdr=(string)$hv;break;}}}if(!preg_match('/^Bearer\s+(\S+)$/i',$hdr,$m))json(['error'=>'Token mancante o non valido'],401);$s=$db->prepare('SELECT t.id,t.computer_id,t.user_id FROM relay_tokens t WHERE t.token_hash=? AND t.revoked_at IS NULL');$s->execute([hash('sha256',$m[1])]);$tok=$s->fetch(PDO::FETCH_ASSOC);if(!$tok)json(['error'=>'Token sconosciuto o revocato'],401);$reports=$in['reports']??[];if(!is_array($reports)||count($reports)>500)json(['error'=>'Payload non valido'],400);$allowed=['git-status','git-log','docker','systemd','http-health','heartbeat','update'];$ins=$db->prepare('INSERT INTO relay_reports(computer_id,user_id,kind,path,payload,observed_at) VALUES(?,?,?,?,?,?)');$accepted=0;foreach($reports as $r){$kind=$r['kind']??'';$data=$r['data']??null;if(!in_array($kind,$allowed,true)||!is_array($data))continue;$obs=trim((string)($r['observed_at']??''));$path=trim((string)($r['path']??''));$ins->execute([$tok['computer_id'],$tok['user_id'],$kind,$path!==''?$path:null,json_encode($data,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES),$obs!==''?$obs:null]);$accepted++;}$currentPaths=[];foreach($reports as $r){if(($r['kind']??'')==='git-status'&&trim((string)($r['path']??''))!=='')$currentPaths[]=trim((string)$r['path']);}$currentPaths=array_values(array_unique($currentPaths));
// Il wipe dei percorsi spariti vale solo per gli scan completi (con heartbeat):
// un report parziale (es. solo esito aggiornamento) non deve cancellare lo stato git.
$fullScan=(bool)array_filter($reports,fn($r)=>($r['kind']??'')==='heartbeat');
if($fullScan&&$currentPaths){$ph=implode(',',array_fill(0,count($currentPaths),'?'));$st=$db->prepare("DELETE FROM relay_reports WHERE computer_id=? AND kind IN ('git-status','git-log') AND (path IS NULL OR path NOT IN ($ph))");$st->execute(array_merge([$tok['computer_id']],$currentPaths));}elseif($fullScan){$db->prepare("DELETE FROM relay_reports WHERE computer_id=? AND kind IN ('git-status','git-log')")->execute([$tok['computer_id']]);}$db->prepare('UPDATE relay_tokens SET last_used_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$tok['id']]);$db->prepare('UPDATE computers SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$tok['computer_id']]);$db->exec("DELETE FROM relay_reports WHERE id NOT IN (SELECT id FROM (SELECT id,ROW_NUMBER() OVER (PARTITION BY computer_id,kind,IFNULL(path,'') ORDER BY id DESC) rn FROM relay_reports) WHERE rn<=10)");
    json(['update_requested'=>consumeUpdateCommand($db,$tok['computer_id']),'expose_paths'=>relayExposurePaths($db,(int)$tok['computer_id'],(int)$tok['user_id']),'ok'=>1,'accepted'=>$accepted,'server_time'=>date('c')]);}
 if($a==='relay-source'||$a==='relay-install'||$a==='relay-kit'||$a==='relay-file'){
    if($a==='relay-source'){$candidates=[__DIR__.'/agent/relay.py',__DIR__.'/agent/agent.py'];}
    elseif($a==='relay-install'){$candidates=[__DIR__.'/agent/install.sh'];}
    elseif($a==='relay-kit'){$candidates=[__DIR__.'/agent/install-kit.sh'];}
    else{$kitFiles=['hubclient.py','hub.py','hub-mcp.py','project-hub-skill.md'];$name=basename((string)($_GET['name']??''));if(!in_array($name,$kitFiles,true))json(['error'=>'File non consentito'],404);$candidates=[__DIR__.'/agent/kit/'.$name];}
    $file=null;foreach($candidates as $candidate){if(is_file($candidate)){$file=$candidate;break;}}
    if(!$file)json(['error'=>'Relay non disponibile'],404);
    header('Content-Type: text/plain; charset=utf-8');header('Cache-Control: no-store');readfile($file);exit;}
 // API bearer per relay e agenti AI: token al posto di sessione+CSRF.
 // Letture: progetti, task, stato relay, computer, documenti.
 // Scritture: progetti (creazione), task e documenti, solo su progetti con ruolo editor/owner.
 $bearerActions=['relay-whoami','relay-poll','relay-update','relay-expose','relay-projects','relay-project-create','relay-state','relay-computers','relay-task','relay-task-delete','relay-documents','relay-document','relay-document-create','relay-document-save','relay-document-rename','relay-document-tag','relay-document-restore','relay-document-delete'];
 $bearerHdr=(string)($_SERVER['HTTP_AUTHORIZATION']??($_SERVER['REDIRECT_HTTP_AUTHORIZATION']??''));
 if($bearerHdr===''&&function_exists('apache_request_headers')){foreach(apache_request_headers()as $hk=>$hv){if(strtolower((string)$hk)==='authorization'){$bearerHdr=(string)$hv;break;}}}
 // relay-state esiste anche come API di sessione: senza Bearer si delega alla sessione.
 if(in_array($a,$bearerActions,true)&&(preg_match('/^Bearer\s+\S+/i',$bearerHdr)||!in_array($a,['relay-state','relay-update'],true))){
    $hdr=$bearerHdr;
    if(!preg_match('/^Bearer\s+(\S+)$/i',$hdr,$m))json(['error'=>'Token mancante o non valido'],401);
    $s=$db->prepare('SELECT t.id tid,t.computer_id,t.user_id FROM relay_tokens t WHERE t.token_hash=? AND t.revoked_at IS NULL');$s->execute([hash('sha256',$m[1])]);$tok=$s->fetch(PDO::FETCH_ASSOC);
    if(!$tok)json(['error'=>'Token sconosciuto o revocato'],401);
    $uid=(int)$tok['user_id'];
    $db->prepare('UPDATE relay_tokens SET last_used_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$tok['tid']]);
    $db->prepare('UPDATE computers SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$tok['computer_id']]);
    $bp=array_merge($_GET,is_array($in)?$in:[]);
    $buName=(string)$db->query('SELECT name FROM users WHERE id='.(int)$uid)->fetchColumn();
    if($a==='relay-whoami'){json(['ok'=>1,'user_id'=>$uid,'computer_id'=>(int)$tok['computer_id'],'user'=>$buName]);}
    if($a==='relay-poll'){
        json(['ok'=>1,'update'=>consumeUpdateCommand($db,(int)$tok['computer_id']),'expose_paths'=>relayExposurePaths($db,(int)$tok['computer_id'],$uid),'server_time'=>date('c')]);
    }
    if($a==='relay-update'){
        $stmt=$db->prepare("INSERT OR REPLACE INTO relay_updates(computer_id,requested_at) SELECT id,? FROM computers WHERE id=? AND user_id=?");
        $stmt->execute([time(),(int)($bp['computer_id']??0),$uid]);
        if(!$stmt->rowCount())json(['error'=>'Macchina non disponibile'],404);
        json(['queued'=>true]);
    }
    if($a==='relay-expose'){
        if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);
        $pid=(int)($bp['project_id']??0);requireProject($pid,$uid,true);
        $folder=trim((string)($bp['folder']??''));
        if(!validExposablePath($folder))json(['error'=>'Percorso non valido: usa un percorso assoluto senza caratteri di controllo']);
        $cid=(int)($bp['computer_id']??0);
        if(!$cid)$cid=(int)$tok['computer_id'];
        $s=$db->prepare('SELECT id FROM computers WHERE id=? AND user_id=?');$s->execute([$cid,$uid]);
        if(!$s->fetchColumn())json(['error'=>'Computer non trovato']);
        $portProvided=array_key_exists('port',$bp);$port=trim((string)($bp['port']??''));
        if($portProvided&&$port!==''&&(!ctype_digit($port)||(int)$port<1||(int)$port>65535))json(['error'=>'Porta non valida']);
        $existing=$db->prepare('SELECT id FROM locations WHERE project_id=? AND computer_id=? AND folder=?');$existing->execute([$pid,$cid,$folder]);$lid=(int)$existing->fetchColumn();
        if($lid){
            if($portProvided)$db->prepare('UPDATE locations SET port=? WHERE id=?')->execute([$port===''?null:(int)$port,$lid]);
            json(['ok'=>1,'id'=>$lid,'computer_id'=>$cid,'folder'=>$folder,'existed'=>true,'expose_paths'=>relayExposurePaths($db,$cid,$uid)]);
        }
        $db->prepare('INSERT INTO locations(project_id,computer_id,computer,folder,port) VALUES(?,?,?,?,?)')->execute([$pid,$cid,'',$folder,$portProvided&&$port!==''?(int)$port:null]);
        $lid=(int)$db->lastInsertId();event($uid,$pid,'Percorso associato: '.$folder);
        json(['ok'=>1,'id'=>$lid,'computer_id'=>$cid,'folder'=>$folder,'existed'=>false,'expose_paths'=>relayExposurePaths($db,$cid,$uid)]);
    }
    if($a==='relay-projects'||$a==='relay-state'||$a==='relay-computers'){
        if($a==='relay-projects'){$s=$db->prepare('SELECT p.*,(SELECT activity_at FROM project_activity WHERE project_id=p.id) activity_at,CASE WHEN p.user_id=? THEN "owner" ELSE pm.role END member_role FROM projects p LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=? WHERE p.user_id=? OR pm.user_id=? ORDER BY p.updated_at DESC,p.id DESC');$s->execute([$uid,$uid,$uid,$uid]);$ps=$s->fetchAll(PDO::FETCH_ASSOC);foreach($ps as &$p){$q=$db->prepare('SELECT l.id,l.project_id,l.folder,l.port,c.id computer_id,c.name computer FROM locations l LEFT JOIN computers c ON c.id=l.computer_id WHERE l.project_id=?');$q->execute([$p['id']]);$p['locations']=$q->fetchAll(PDO::FETCH_ASSOC);$q=$db->prepare('SELECT id,project_id,label,url,favicon_url FROM project_links WHERE project_id=? ORDER BY id');$q->execute([$p['id']]);$p['links']=$q->fetchAll(PDO::FETCH_ASSOC);$q=$db->prepare('SELECT t.* FROM tasks t WHERE t.project_id=? ORDER BY t.id');$q->execute([$p['id']]);$p['tasks']=$q->fetchAll(PDO::FETCH_ASSOC);}json($ps);}
        if($a==='relay-state'){$s=$db->prepare("SELECT r.computer_id,r.kind,r.path,r.payload,r.observed_at,r.received_at,c.name computer FROM relay_reports r LEFT JOIN computers c ON c.id=r.computer_id WHERE r.id IN (SELECT MAX(id) FROM relay_reports WHERE user_id=? AND ((kind IN ('git-status','git-log') AND path IS NOT NULL) OR kind IN ('heartbeat','update')) GROUP BY computer_id,path,kind)");$s->execute([$uid]);$out=[];foreach($s->fetchAll(PDO::FETCH_ASSOC)as $r){$r['data']=json_decode((string)$r['payload'],true);unset($r['payload']);$out[]=$r;}json($out);}
        $s=$db->prepare('SELECT c.*,COUNT(l.id) paths,(SELECT COUNT(*) FROM relay_tokens t WHERE t.computer_id=c.id AND t.revoked_at IS NULL) has_relay,(SELECT requested_at FROM relay_updates u WHERE u.computer_id=c.id) update_requested_at,(SELECT picked_at FROM relay_updates u WHERE u.computer_id=c.id) update_picked_at FROM computers c LEFT JOIN locations l ON l.computer_id=c.id JOIN projects p ON p.id=l.project_id WHERE c.user_id=? GROUP BY c.id UNION SELECT c.*,0 paths,(SELECT COUNT(*) FROM relay_tokens t WHERE t.computer_id=c.id AND t.revoked_at IS NULL) has_relay,(SELECT requested_at FROM relay_updates u WHERE u.computer_id=c.id) update_requested_at,(SELECT picked_at FROM relay_updates u WHERE u.computer_id=c.id) update_picked_at FROM computers c WHERE c.user_id=? AND NOT EXISTS(SELECT 1 FROM locations l WHERE l.computer_id=c.id) ORDER BY name');$s->execute([$uid,$uid]);json($s->fetchAll(PDO::FETCH_ASSOC));
    }
    if($a==='relay-project-create'){
        if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);
        $url=trim((string)($bp['repo_url']??''));if($url!==''){$rp=parse_url($url);if(strlen($url)>2048||!filter_var($url,FILTER_VALIDATE_URL)||!in_array(strtolower((string)($rp['scheme']??'')),['http','https'],true)||empty($rp['host'])||isset($rp['user'])||isset($rp['pass']))json(['error'=>'URL repository non valido: usa un URL HTTP o HTTPS']);}
        $remote=null;if($url&&githubRepo($url)){$bu=$db->query('SELECT * FROM users WHERE id='.(int)$uid)->fetch(PDO::FETCH_ASSOC);try{$remote=githubInfo($url,$bu?:['id'=>$uid]);}catch(Throwable $e){/* Keep manually entered values when GitHub is temporarily unavailable. */}}
        $name=trim((string)($remote['name']??($bp['name']??'')));if(!$name)json(['error'=>'Inserisci un nome o un URL GitHub valido']);
        $fields=[$name,$remote!==null?(string)$remote['description']:trim((string)($bp['description']??'')),$bp['status']??'active',$remote!==null?'GitHub':($bp['provider']??'GitHub'),$remote['repo_url']??$url,$remote['last_commit']??trim((string)($bp['last_commit']??'')),$remote!==null?substr((string)($remote['commit_date']??''),0,10):($bp['commit_date']??''),$remote['branch']??($bp['default_branch']??'')];
        // Una eventuale location va validata prima di creare il progetto, per non
        // lasciare record parziali se il computer non appartiene all'utente.
        $folder=trim((string)($bp['folder']??''));$cid=(int)($bp['computer_id']??0);
        if($folder!==''&&!$cid)$cid=(int)$tok['computer_id'];
        if($folder!==''&&!validExposablePath($folder))json(['error'=>'Percorso non valido: usa un percorso assoluto senza caratteri di controllo']);
        if($folder!==''){$s=$db->prepare('SELECT id FROM computers WHERE id=? AND user_id=?');$s->execute([$cid,$uid]);if(!$s->fetchColumn())json(['error'=>'Computer non trovato']);}
        $port=trim((string)($bp['port']??''));if($port!==''&&(!ctype_digit($port)||(int)$port<1||(int)$port>65535))json(['error'=>'Porta non valida']);
        $s=$db->prepare('INSERT INTO projects(name,description,status,provider,repo_url,last_commit,commit_date,default_branch,user_id) VALUES(?,?,?,?,?,?,?,?,?)');$s->execute([...$fields,$uid]);$pid=(int)$db->lastInsertId();
        $db->prepare('INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES(?,?,?)')->execute([$pid,$uid,'owner']);
        if($folder!=='')$db->prepare('INSERT INTO locations(project_id,computer_id,computer,folder,port) VALUES(?,?,?,?,?)')->execute([$pid,$cid,'',$folder,$port===''?null:(int)$port]);
        event($uid,$pid,'Progetto creato: '.$name);json(['ok'=>1,'id'=>$pid,'remote'=>$remote]);
    }
    if($a==='relay-task'){
        if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);
        $pid=(int)($bp['project_id']??0);requireProject($pid,$uid,true);
        $title=trim((string)($bp['title']??''));if(!$title)json(['error'=>'Inserisci il testo del task']);
        $priority=in_array($bp['priority']??'medium',['low','medium','high'],true)?$bp['priority']:'medium';
        $due=trim((string)($bp['due_date']??''));if($due!==''&&!preg_match('/^\d{4}-\d{2}-\d{2}$/',$due))$due='';
        if(!empty($bp['id'])){$s=$db->prepare('UPDATE tasks SET title=?,done=?,due_date=?,priority=? WHERE id=? AND project_id=?');$s->execute([$title,!empty($bp['done'])?1:0,$due,$priority,(int)$bp['id'],$pid]);json(['ok'=>1,'id'=>(int)$bp['id']]);}
        $s=$db->prepare('INSERT INTO tasks(project_id,title,done,due_date,priority) VALUES(?,?,0,?,?)');$s->execute([$pid,$title,$due,$priority]);$newId=(int)$db->lastInsertId();event($uid,$pid,'Task aggiunto');json(['ok'=>1,'id'=>$newId]);
    }
    if($a==='relay-task-delete'){
        if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);
        $pid=(int)($bp['project_id']??0);requireProject($pid,$uid,true);
        $db->prepare('DELETE FROM tasks WHERE id=? AND project_id=?')->execute([(int)($bp['id']??0),$pid]);event($uid,$pid,'Task eliminato');json(['ok'=>1]);
    }
    if($a==='relay-documents'){$pid=(int)($bp['project_id']??0);requireProject($pid,$uid);$s=$db->prepare("SELECT d.id,d.project_id,d.title,d.created_at,d.updated_at,(SELECT COUNT(*) FROM document_versions v WHERE v.document_id=d.id) revs,(SELECT v.tag FROM document_versions v WHERE v.document_id=d.id AND v.tag<>'' ORDER BY v.rev DESC LIMIT 1) latest_tag FROM documents d WHERE d.project_id=? ORDER BY d.updated_at DESC,d.id DESC");$s->execute([$pid]);json($s->fetchAll(PDO::FETCH_ASSOC));}
    if($a==='relay-document'){$did=(int)($bp['document_id']??0);$s=$db->prepare('SELECT d.* FROM documents d WHERE d.id=?');$s->execute([$did]);$d=$s->fetch(PDO::FETCH_ASSOC);if(!$d)json(['error'=>'Documento non trovato'],404);requireProject((int)$d['project_id'],$uid);$v=$db->prepare('SELECT id,rev,hash,author_name,tag,created_at FROM document_versions WHERE document_id=? ORDER BY rev DESC');$v->execute([$did]);$vers=$v->fetchAll(PDO::FETCH_ASSOC);$latest=$vers[0]??null;$l=$db->prepare('SELECT content FROM document_versions WHERE document_id=? ORDER BY rev DESC LIMIT 1');$l->execute([$did]);$content=$l->fetchColumn();$list=[];foreach($vers as $x){$list[]=['id'=>(int)$x['id'],'rev'=>(int)$x['rev'],'hash'=>substr((string)$x['hash'],0,10),'tag'=>(string)$x['tag'],'author'=>(string)$x['author_name'],'created_at'=>$x['created_at']];}json(['ok'=>1,'document'=>['id'=>(int)$d['id'],'project_id'=>(int)$d['project_id'],'title'=>$d['title'],'created_at'=>$d['created_at'],'updated_at'=>$d['updated_at']],'rev'=>$latest?(int)$latest['rev']:0,'hash'=>$latest?substr((string)$latest['hash'],0,10):'','content'=>$content===false?'':(string)$content,'versions'=>$list]);}
    if($a==='relay-document-create'){$pid=(int)($bp['project_id']??0);requireProject($pid,$uid,true);$title=trim(mb_substr((string)($bp['title']??''),0,120));if($title==='')json(['error'=>'Inserisci un titolo']);$db->prepare('INSERT INTO documents(project_id,title,created_by) VALUES(?,?,?)')->execute([$pid,$title,$uid]);$did=(int)$db->lastInsertId();$content='# '.$title."\n";$db->prepare('INSERT INTO document_versions(document_id,rev,hash,content,author_id,author_name) VALUES(?,1,?,?,?,?)')->execute([$did,hash('sha256',$content),$content,$uid,$buName]);json(['ok'=>1,'id'=>$did]);}
    if($a==='relay-document-save'){$did=(int)($bp['document_id']??0);$s=$db->prepare('SELECT project_id FROM documents WHERE id=?');$s->execute([$did]);$pid=$s->fetchColumn();if(!$pid)json(['error'=>'Documento non trovato'],404);requireProject((int)$pid,$uid,true);if(!isset($bp['content'])||!is_string($bp['content']))json(['error'=>'Contenuto non valido']);$base=(int)($bp['base_rev']??-1);$l=$db->prepare('SELECT rev,hash FROM document_versions WHERE document_id=? ORDER BY rev DESC LIMIT 1');$l->execute([$did]);$latest=$l->fetch(PDO::FETCH_ASSOC);$latestRev=$latest?(int)$latest['rev']:0;if($base!==$latestRev)json(['conflict'=>true,'rev'=>$latestRev,'hash'=>$latest?substr((string)$latest['hash'],0,10):'']);$hash=hash('sha256',$bp['content']);if($latest&&hash_equals((string)$latest['hash'],$hash))json(['ok'=>1,'rev'=>$latestRev,'hash'=>substr($hash,0,10),'unchanged'=>true]);$rev=$latestRev+1;$db->prepare('INSERT INTO document_versions(document_id,rev,hash,content,author_id,author_name) VALUES(?,?,?,?,?,?)')->execute([$did,$rev,$hash,$bp['content'],$uid,$buName]);$db->prepare('UPDATE documents SET updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$did]);json(['ok'=>1,'rev'=>$rev,'hash'=>substr($hash,0,10)]);}
    if($a==='relay-document-tag'||$a==='relay-document-rename'||$a==='relay-document-restore'||$a==='relay-document-delete'){
        if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);
        $did=(int)($bp['document_id']??0);$s=$db->prepare('SELECT project_id FROM documents WHERE id=?');$s->execute([$did]);$pid=$s->fetchColumn();if(!$pid)json(['error'=>'Documento non trovato'],404);requireProject((int)$pid,$uid,true);
        if($a==='relay-document-delete'){$db->prepare('DELETE FROM documents WHERE id=?')->execute([$did]);json(['ok'=>1]);}
        if($a==='relay-document-rename'){$title=trim(mb_substr((string)($bp['title']??''),0,120));if($title==='')json(['error'=>'Inserisci un titolo']);$db->prepare('UPDATE documents SET title=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$title,$did]);json(['ok'=>1]);}
        if($a==='relay-document-tag'){$rev=(int)($bp['rev']??0);$tag=trim(mb_substr((string)($bp['tag']??''),0,60));$chk=$db->prepare('SELECT id FROM document_versions WHERE document_id=? AND rev=?');$chk->execute([$did,$rev]);if(!$chk->fetchColumn())json(['error'=>'Versione non trovata'],404);if($tag!==''){$t=$db->prepare('SELECT rev FROM document_versions WHERE document_id=? AND tag=? AND rev<>?');$t->execute([$did,$tag,$rev]);if($t->fetchColumn())json(['error'=>'Esiste già una versione con questo tag']);}$db->prepare('UPDATE document_versions SET tag=? WHERE document_id=? AND rev=?')->execute([$tag,$did,$rev]);json(['ok'=>1]);}
        $rev=(int)($bp['rev']??0);$v=$db->prepare('SELECT content FROM document_versions WHERE document_id=? AND rev=?');$v->execute([$did,$rev]);$content=$v->fetchColumn();if($content===false)json(['error'=>'Versione non trovata'],404);$l=$db->prepare('SELECT rev FROM document_versions WHERE document_id=? ORDER BY rev DESC LIMIT 1');$l->execute([$did]);$newRev=(int)$l->fetchColumn()+1;$db->prepare('INSERT INTO document_versions(document_id,rev,hash,content,author_id,author_name) VALUES(?,?,?,?,?,?)')->execute([$did,$newRev,hash('sha256',(string)$content),(string)$content,$uid,$buName]);$db->prepare('UPDATE documents SET updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$did]);json(['ok'=>1,'rev'=>$newRev]);
    }
    json(['error'=>'Azione sconosciuta'],404);
 }
 $u=auth(); $uid=(int)$u['id'];
 $readOnlyApis=['oidc-config','backup-status','session','list','computers','relay-tokens','relay-state','relay-version','members','notifications','admin-users'];
 if(!in_array($a,$readOnlyApis,true)){if($_SERVER['REQUEST_METHOD']!=='POST')json(['error'=>'Metodo non consentito'],405);requireCsrf();}
 if($a==='relay-update'){
    $stmt=$db->prepare("INSERT OR REPLACE INTO relay_updates(computer_id,requested_at) SELECT id,? FROM computers WHERE id=? AND user_id=?");
    $stmt->execute([time(),(int)($in['computer_id']??0),$uid]);
    if(!$stmt->rowCount())json(['error'=>'Macchina non disponibile'],404);
    json(['queued'=>true]);
 }
 if($a==='admin-users'||$a==='admin-access'||$a==='admin-create'){
  if(empty($u['is_admin']))json(['error'=>'Accesso riservato agli amministratori'],403);
  if($a==='admin-users')json($db->query('SELECT id,name,email,is_admin,disabled,created_at FROM users ORDER BY name,email')->fetchAll(PDO::FETCH_ASSOC));
  if($a==='admin-create'){
   $name=trim((string)($in['name']??''));$email=strtolower(trim((string)($in['email']??'')));$password=(string)($in['password']??'');
   if($name===''||strlen($name)>480||!filter_var($email,FILTER_VALIDATE_EMAIL)||strlen($password)<8)json(['error'=>'Inserisci nome, email valida e password di almeno 8 caratteri'],400);
   try{$st=$db->prepare('INSERT INTO users(name,email,password,is_admin,disabled) VALUES(?,?,?,?,0)');$st->execute([$name,$email,password_hash($password,PASSWORD_DEFAULT),!empty($in['is_admin'])?1:0]);json(['ok'=>true]);}catch(PDOException $e){if($e->getCode()==='23000')json(['error'=>'Questa email è già registrata'],409);throw $e;}
  }
  $target=(int)($in['id']??0);$disabled=!empty($in['disabled'])?1:0;$admin=!empty($in['is_admin'])?1:0;
  if($target===$uid && ($disabled || !$admin))json(['error'=>'Non puoi disattivare o revocare il tuo accesso amministratore'],400);
  if($disabled && $admin)json(['error'=>'Un amministratore disattivato non può conservare il ruolo'],400);
  $st=$db->prepare('UPDATE users SET disabled=?,is_admin=? WHERE id=?');$st->execute([$disabled,$admin,$target]);
  if(!$st->rowCount())json(['error'=>'Utente non trovato o nessuna modifica'],400);json(['ok'=>true]);
 }
 if($a==='account-name'){$name=trim((string)($in['name']??''));if($name==='' || strlen($name)>480)json(['error'=>'Inserisci un nome valido (massimo 120 caratteri)']);$db->prepare('UPDATE users SET name=? WHERE id=?')->execute([$name,$uid]);json(['ok'=>1,'user'=>user()]);}
 if($a==='account-password'){$old=(string)($in['current_password']??'');$new=(string)($in['new_password']??'');$s=$db->prepare('SELECT password FROM users WHERE id=?');$s->execute([$uid]);if(!password_verify($old,(string)$s->fetchColumn()))json(['error'=>'Password attuale non corretta'],403);if(strlen($new)<8)json(['error'=>'La nuova password deve contenere almeno 8 caratteri']);$db->prepare('UPDATE users SET password=? WHERE id=?')->execute([password_hash($new,PASSWORD_DEFAULT),$uid]);session_regenerate_id(true);$_SESSION['csrf_token']=bin2hex(random_bytes(32));json(['ok'=>1,'csrf'=>$_SESSION['csrf_token']]);}
 function gitPathAllowed($path,$uid){global $db,$u;if(!integrationUserAllowed('GIT_SERVICE_USERS',$u))return false;$folder=trim((string)$path);if($folder==='')return false;$s=$db->prepare('SELECT 1 FROM locations l JOIN projects p ON p.id=l.project_id WHERE TRIM(l.folder)=? AND (p.user_id=? OR EXISTS(SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.user_id=?)) LIMIT 1');$s->execute([$folder,$uid,$uid]);return (bool)$s->fetchColumn();}
 if($a==='list'){$s=$db->prepare('SELECT p.*,(SELECT activity_at FROM project_activity WHERE project_id=p.id) activity_at,CASE WHEN p.user_id=? THEN "owner" ELSE pm.role END member_role FROM projects p LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=? WHERE p.user_id=? OR pm.user_id=? ORDER BY p.updated_at DESC,p.id DESC');$s->execute([$uid,$uid,$uid,$uid]);$ps=$s->fetchAll(PDO::FETCH_ASSOC);foreach($ps as &$p){$q=$db->prepare('SELECT l.id,l.project_id,l.folder,l.port,c.id computer_id,c.name computer FROM locations l LEFT JOIN computers c ON c.id=l.computer_id WHERE l.project_id=?');$q->execute([$p['id']]);$p['locations']=$q->fetchAll(PDO::FETCH_ASSOC);$q=$db->prepare('SELECT id,project_id,label,url,favicon_url FROM project_links WHERE project_id=? ORDER BY id');$q->execute([$p['id']]);$p['links']=$q->fetchAll(PDO::FETCH_ASSOC);$q=$db->prepare('SELECT t.* FROM tasks t WHERE t.project_id=? ORDER BY t.id');$q->execute([$p['id']]);$p['tasks']=$q->fetchAll(PDO::FETCH_ASSOC);}json($ps);}
 if($a==='computers'){$s=$db->prepare('SELECT c.*,COUNT(l.id) paths,(SELECT COUNT(*) FROM relay_tokens t WHERE t.computer_id=c.id AND t.revoked_at IS NULL) has_relay,(SELECT requested_at FROM relay_updates u WHERE u.computer_id=c.id) update_requested_at,(SELECT picked_at FROM relay_updates u WHERE u.computer_id=c.id) update_picked_at FROM computers c LEFT JOIN locations l ON l.computer_id=c.id JOIN projects p ON p.id=l.project_id WHERE c.user_id=? GROUP BY c.id UNION SELECT c.*,0 paths,(SELECT COUNT(*) FROM relay_tokens t WHERE t.computer_id=c.id AND t.revoked_at IS NULL) has_relay,(SELECT requested_at FROM relay_updates u WHERE u.computer_id=c.id) update_requested_at,(SELECT picked_at FROM relay_updates u WHERE u.computer_id=c.id) update_picked_at FROM computers c WHERE c.user_id=? AND NOT EXISTS(SELECT 1 FROM locations l WHERE l.computer_id=c.id) ORDER BY name');$s->execute([$uid,$uid]);json($s->fetchAll(PDO::FETCH_ASSOC));}
 if($a==='computer'){$name=trim($in['name']??'');if(!$name)json(['error'=>'Inserisci il nome del computer']);$s=$db->prepare('INSERT OR IGNORE INTO computers(user_id,name) VALUES(?,?)');$s->execute([$uid,$name]);json(['ok'=>1]);}
 if($a==='remove-computer'){$s=$db->prepare('DELETE FROM computers WHERE id=? AND user_id=?');$s->execute([(int)$in['id'],$uid]);json(['ok'=>1]);}
 if($a==='relay-state'){$s=$db->prepare("SELECT r.computer_id,r.kind,r.path,r.payload,r.observed_at,r.received_at FROM relay_reports r WHERE r.id IN (SELECT MAX(id) FROM relay_reports WHERE user_id=? AND ((kind IN ('git-status','git-log') AND path IS NOT NULL) OR kind IN ('heartbeat','update')) GROUP BY computer_id,path,kind)");$s->execute([$uid]);$out=[];foreach($s->fetchAll(PDO::FETCH_ASSOC)as $r){$r['data']=json_decode((string)$r['payload'],true);unset($r['payload']);$out[]=$r;}json($out);}
 if($a==='relay-version'){$relayFile=__DIR__.'/agent/relay.py';if(!is_file($relayFile))$relayFile=__DIR__.'/agent/agent.py';$src=is_file($relayFile)?(string)file_get_contents($relayFile):'';preg_match('/^VERSION\s*=\s*"([^"]+)"/m',$src,$vm);json(['ok'=>1,'version'=>$vm[1]??'']);}
 if($a==='relay-tokens'){$s=$db->prepare('SELECT t.id,t.computer_id,c.name computer,t.created_at,t.last_used_at,t.revoked_at FROM relay_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.user_id=? ORDER BY t.id DESC');$s->execute([$uid]);json($s->fetchAll(PDO::FETCH_ASSOC));}
 if($a==='relay-token-create'){$cid=(int)($in['computer_id']??0);$s=$db->prepare('SELECT id FROM computers WHERE id=? AND user_id=?');$s->execute([$cid,$uid]);if(!$s->fetchColumn())json(['error'=>'Computer non trovato']);$token='ph_'.bin2hex(random_bytes(24));$db->prepare('INSERT INTO relay_tokens(computer_id,user_id,token_hash) VALUES(?,?,?)')->execute([$cid,$uid,hash('sha256',$token)]);json(['ok'=>1,'token'=>$token]);}
 if($a==='relay-token-revoke'){$db->prepare('UPDATE relay_tokens SET revoked_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND revoked_at IS NULL')->execute([(int)($in['id']??0),$uid]);json(['ok'=>1]);}
 if($a==='save'){$id=(int)($in['id']??0);$url=trim($in['repo_url']??'');if($url!==''){$rp=parse_url($url);if(strlen($url)>2048||!filter_var($url,FILTER_VALIDATE_URL)||!in_array(strtolower((string)($rp['scheme']??'')),['http','https'],true)||empty($rp['host'])||isset($rp['user'])||isset($rp['pass']))json(['error'=>'URL repository non valido: usa un URL HTTP o HTTPS']);}$remote=null;if($url&&githubRepo($url)){try{$remote=githubInfo($url,$u);}catch(Throwable $e){/* Keep manually entered values when GitHub is temporarily unavailable. */}}$name=trim($remote['name']??($in['name']??''));if(!$name)json(['error'=>'Inserisci un nome o un URL GitHub valido']);$fields=[$name,$remote!==null?(string)$remote['description']:trim($in['description']??''),$in['status']??'active',$remote!==null?'GitHub':($in['provider']??'GitHub'),$remote['repo_url']??$url,$remote['last_commit']??trim($in['last_commit']??''),$remote!==null?substr((string)($remote['commit_date']??''),0,10):($in['commit_date']??''),$remote['branch']??($in['default_branch']??'')];if($id){requireProject($id,$uid,true);$s=$db->prepare('UPDATE projects SET name=?,description=?,status=?,provider=?,repo_url=?,last_commit=?,commit_date=?,default_branch=?,updated_at=CURRENT_TIMESTAMP WHERE id=?');$s->execute([...$fields,$id]);}else{$s=$db->prepare('INSERT INTO projects(name,description,status,provider,repo_url,last_commit,commit_date,default_branch,user_id) VALUES(?,?,?,?,?,?,?,?,?)');$s->execute([...$fields,$uid]);$id=$db->lastInsertId();$db->prepare('INSERT OR IGNORE INTO project_members(project_id,user_id,role) VALUES(?,?,?)')->execute([$id,$uid,'owner']);}event($uid,$id,'Progetto aggiornato: '.$name);json(['ok'=>1,'id'=>$id,'remote'=>$remote]);}
 if($a==='delete'){if(projectRole((int)$in['id'],$uid)!=='owner')json(['error'=>'Solo il proprietario può eliminare']);$s=$db->prepare('DELETE FROM projects WHERE id=? AND user_id=?');$s->execute([(int)$in['id'],$uid]);json(['ok'=>1]);}
 if($a==='members'){requireProject((int)$in['project_id'],$uid);$s=$db->prepare('SELECT u.id,u.name,u.email,pm.role FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=?');$s->execute([(int)$in['project_id']]);json($s->fetchAll(PDO::FETCH_ASSOC));}
 if($a==='share'){if(projectRole((int)$in['project_id'],$uid)!=='owner')json(['error'=>'Solo il proprietario può condividere']);$email=strtolower(trim($in['email']??''));$role=in_array($in['role']??'viewer',['viewer','editor'],true)?$in['role']:'viewer';$s=$db->prepare('SELECT id FROM users WHERE email=?');$s->execute([$email]);$member=$s->fetchColumn();if(!$member)json(['error'=>'Utente non trovato']);$db->prepare('INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,?) ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role')->execute([(int)$in['project_id'],$member,$role]);event($member,(int)$in['project_id'],'Sei stato aggiunto a un progetto');json(['ok'=>1]);}
 if($a==='unshare'){if(projectRole((int)$in['project_id'],$uid)!=='owner')json(['error'=>'Solo il proprietario può rimuovere membri']);$db->prepare('DELETE FROM project_members WHERE project_id=? AND user_id=?')->execute([(int)$in['project_id'],(int)$in['user_id']]);json(['ok'=>1]);}
 if($a==='notifications'){$s=$db->prepare('SELECT n.*,p.name project FROM notifications n LEFT JOIN projects p ON p.id=n.project_id WHERE n.user_id=? ORDER BY n.id DESC LIMIT 20');$s->execute([$uid]);json($s->fetchAll(PDO::FETCH_ASSOC));}
 if($a==='notifications-read'){$db->prepare('UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=?')->execute([$uid]);json(['ok'=>1]);}
 if($a==='task'){$pid=(int)$in['project_id'];requireProject($pid,$uid,true);$title=trim((string)($in['title']??''));if(!$title)json(['error'=>'Inserisci il testo del task']);$priority=in_array($in['priority']??'medium',['low','medium','high'],true)?$in['priority']:'medium';$due=trim((string)($in['due_date']??''));if($due!==''&&!preg_match('/^\d{4}-\d{2}-\d{2}$/',$due))$due='';if(!empty($in['id'])){$s=$db->prepare('UPDATE tasks SET title=?,done=?,due_date=?,priority=? WHERE id=? AND project_id=?');$s->execute([$title,!empty($in['done'])?1:0,$due,$priority,(int)$in['id'],$pid]);}else{$s=$db->prepare('INSERT INTO tasks(project_id,title,done,due_date,priority) VALUES(?,?,0,?,?)');$s->execute([$pid,$title,$due,$priority]);}event($uid,$pid,'Task aggiornato');json(['ok'=>1]);}
 if($a==='delete-task'){$pid=(int)$in['project_id'];requireProject($pid,$uid,true);$s=$db->prepare('DELETE FROM tasks WHERE id=? AND project_id=?');$s->execute([(int)($in['id']??0),$pid]);event($uid,$pid,'Task eliminato');json(['ok'=>1]);}
 if($a==='project-link'){$pid=(int)($in['project_id']??0);requireProject($pid,$uid,true);$link=projectLink($in['url']??'');if(!$link)json(['error'=>'Inserisci un URL HTTP o HTTPS valido']);$label=trim((string)($in['label']??''));if($label==='')$label=$link['host'];$s=$db->prepare('INSERT INTO project_links(project_id,label,url,favicon_url) VALUES(?,?,?,?)');$s->execute([$pid,substr($label,0,120),$link['url'],$link['favicon_url']]);event($uid,$pid,'Link aggiunto al progetto');json(['ok'=>1]);}
 if($a==='remove-project-link'){$pid=(int)($in['project_id']??0);requireProject($pid,$uid,true);$s=$db->prepare('DELETE FROM project_links WHERE id=? AND project_id=?');$s->execute([(int)($in['id']??0),$pid]);event($uid,$pid,'Link rimosso dal progetto');json(['ok'=>1]);}
 if($a==='location'){requireProject((int)$in['project_id'],$uid,true);$port=trim((string)($in['port']??''));if($port!==''&&(!ctype_digit($port)||(int)$port<1||(int)$port>65535))json(['error'=>'Porta non valida']);$s=$db->prepare('INSERT INTO locations(project_id,computer_id,computer,folder,port) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM computers WHERE id=? AND user_id=?)');$s->execute([(int)$in['project_id'],(int)$in['computer_id'],'',trim($in['folder']),$port===''?null:(int)$port,(int)$in['computer_id'],$uid]);json(['ok'=>1]);}
 if($a==='update-location'){$pid=(int)($in['project_id']??0);requireProject($pid,$uid,true);$folder=trim($in['folder']??'');if(!$folder)json(['error'=>'Inserisci un percorso']);$sets='folder=?';$args=[$folder];if(array_key_exists('port',$in)){$port=trim((string)$in['port']);if($port!==''&&(!ctype_digit($port)||(int)$port<1||(int)$port>65535))json(['error'=>'Porta non valida']);$sets.=',port=?';$args[]=$port===''?null:(int)$port;}$args[]=(int)($in['id']??0);$args[]=$pid;$s=$db->prepare("UPDATE locations SET $sets WHERE id=? AND project_id=?");$s->execute($args);json(['ok'=>1]);}
 if($a==='remove-location'){requireProject((int)$in['project_id'],$uid,true);$s=$db->prepare('DELETE FROM locations WHERE id=? AND project_id=?');$s->execute([(int)$in['id'],(int)$in['project_id']]);json(['ok'=>1]);}
 if($a==='git-info'){if(!gitPathAllowed($in['path']??'',$uid))json(['error'=>'Percorso non associato a un progetto a cui hai accesso']);if($gitServiceUrl){try{json(gitServiceRequest('git-info',$in['path']??''));}catch(Throwable $e){json(['error'=>$e->getMessage()]);}}$path=validGitPath($in['path']??'');if(!$path)json(['error'=>'Percorso Git non valido o non autorizzato']);$run=function($cmd)use($path){return trim((string)shell_exec('git -C '.escapeshellarg($path).' '.$cmd.' 2>/dev/null'));};$line=$run('log -1 --format=%s|%cI');$parts=explode('|',$line,2);$branches=array_values(array_filter(explode("\n",$run('for-each-ref --format=%(refname:short)|%(objectname:short)|%(subject) refs/heads refs/remotes'))));json(['ok'=>1,'last_commit'=>$parts[0]??'','commit_date'=>$parts[1]??'','branch'=>($run('branch --show-current')?:'HEAD'),'branches'=>$branches]);}
 if($a==='git-tree'){if(!gitPathAllowed($in['path']??'',$uid))json(['error'=>'Percorso non associato a un progetto a cui hai accesso']);if($gitServiceUrl){try{json(gitServiceRequest('git-tree',$in['path']??''));}catch(Throwable $e){json(['error'=>$e->getMessage()]);}}$path=validGitPath($in['path']??'');if(!$path)json(['error'=>'Percorso Git non valido o non autorizzato']);$log=shell_exec('git -C '.escapeshellarg($path).' log --all --date=short --pretty=format:%h|%ad|%an|%D|%s --max-count=120 2>/dev/null');json(['ok'=>1,'commits'=>array_values(array_filter(explode("\n",trim((string)$log))))]);}
 if($a==='github-info'){try{json(['ok'=>1]+githubInfo($in['url']??'',$u));}catch(Throwable $e){json(['error'=>$e->getMessage()]);}}
 /* ---------- documentazione di progetto: markdown versionato ---------- */
 if($a==='documents'){ $pid=(int)($in['project_id']??0); requireProject($pid,$uid); $s=$db->prepare("SELECT d.id,d.project_id,d.title,d.created_at,d.updated_at,(SELECT COUNT(*) FROM document_versions v WHERE v.document_id=d.id) revs,(SELECT v.tag FROM document_versions v WHERE v.document_id=d.id AND v.tag<>'' ORDER BY v.rev DESC LIMIT 1) latest_tag FROM documents d WHERE d.project_id=? ORDER BY d.updated_at DESC,d.id DESC"); $s->execute([$pid]); json($s->fetchAll(PDO::FETCH_ASSOC)); }
 if($a==='document'){ $did=(int)($in['document_id']??0); $s=$db->prepare('SELECT d.* FROM documents d WHERE d.id=?'); $s->execute([$did]); $d=$s->fetch(PDO::FETCH_ASSOC); if(!$d)json(['error'=>'Documento non trovato'],404); requireProject((int)$d['project_id'],$uid); $v=$db->prepare('SELECT id,rev,hash,author_name,tag,created_at FROM document_versions WHERE document_id=? ORDER BY rev DESC'); $v->execute([$did]); $vers=$v->fetchAll(PDO::FETCH_ASSOC); $latest=$vers[0]??null; $l=$db->prepare('SELECT content FROM document_versions WHERE document_id=? ORDER BY rev DESC LIMIT 1'); $l->execute([$did]); $content=$l->fetchColumn(); $list=[]; foreach($vers as $x){$list[]=['id'=>(int)$x['id'],'rev'=>(int)$x['rev'],'hash'=>substr((string)$x['hash'],0,10),'tag'=>(string)$x['tag'],'author'=>(string)$x['author_name'],'created_at'=>$x['created_at']];} json(['ok'=>1,'document'=>['id'=>(int)$d['id'],'project_id'=>(int)$d['project_id'],'title'=>$d['title'],'created_at'=>$d['created_at'],'updated_at'=>$d['updated_at']],'rev'=>$latest?(int)$latest['rev']:0,'hash'=>$latest?substr((string)$latest['hash'],0,10):'','content'=>$content===false?'':(string)$content,'versions'=>$list]); }
 if($a==='document-create'){ $pid=(int)($in['project_id']??0); requireProject($pid,$uid,true); $title=trim(mb_substr((string)($in['title']??''),0,120)); if($title==='')json(['error'=>'Inserisci un titolo']); $db->prepare('INSERT INTO documents(project_id,title,created_by) VALUES(?,?,?)')->execute([$pid,$title,$uid]); $did=(int)$db->lastInsertId(); $content='# '.$title."\n"; $db->prepare('INSERT INTO document_versions(document_id,rev,hash,content,author_id,author_name) VALUES(?,1,?,?,?,?)')->execute([$did,hash('sha256',$content),$content,$uid,(string)$u['name']]); json(['ok'=>1,'id'=>$did]); }
 if($a==='document-save'){ $did=(int)($in['document_id']??0); $s=$db->prepare('SELECT project_id FROM documents WHERE id=?'); $s->execute([$did]); $pid=$s->fetchColumn(); if(!$pid)json(['error'=>'Documento non trovato'],404); requireProject((int)$pid,$uid,true); if(!isset($in['content'])||!is_string($in['content']))json(['error'=>'Contenuto non valido']); $base=(int)($in['base_rev']??-1); $l=$db->prepare('SELECT rev,hash FROM document_versions WHERE document_id=? ORDER BY rev DESC LIMIT 1'); $l->execute([$did]); $latest=$l->fetch(PDO::FETCH_ASSOC); $latestRev=$latest?(int)$latest['rev']:0; if($base!==$latestRev)json(['conflict'=>true,'rev'=>$latestRev,'hash'=>$latest?substr((string)$latest['hash'],0,10):'']); $hash=hash('sha256',$in['content']); if($latest&&hash_equals((string)$latest['hash'],$hash))json(['ok'=>1,'rev'=>$latestRev,'hash'=>substr($hash,0,10),'unchanged'=>true]); $rev=$latestRev+1; $db->prepare('INSERT INTO document_versions(document_id,rev,hash,content,author_id,author_name) VALUES(?,?,?,?,?,?)')->execute([$did,$rev,$hash,$in['content'],$uid,(string)$u['name']]); $db->prepare('UPDATE documents SET updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$did]); json(['ok'=>1,'rev'=>$rev,'hash'=>substr($hash,0,10)]); }
 if($a==='document-tag'){ $did=(int)($in['document_id']??0); $rev=(int)($in['rev']??0); $tag=trim(mb_substr((string)($in['tag']??''),0,60)); $s=$db->prepare('SELECT project_id FROM documents WHERE id=?'); $s->execute([$did]); $pid=$s->fetchColumn(); if(!$pid)json(['error'=>'Documento non trovato'],404); requireProject((int)$pid,$uid,true); $chk=$db->prepare('SELECT id FROM document_versions WHERE document_id=? AND rev=?'); $chk->execute([$did,$rev]); if(!$chk->fetchColumn())json(['error'=>'Versione non trovata'],404); if($tag!==''){ $t=$db->prepare('SELECT rev FROM document_versions WHERE document_id=? AND tag=? AND rev<>?'); $t->execute([$did,$tag,$rev]); if($t->fetchColumn())json(['error'=>'Esiste già una versione con questo tag']); } $db->prepare('UPDATE document_versions SET tag=? WHERE document_id=? AND rev=?')->execute([$tag,$did,$rev]); json(['ok'=>1]); }
 if($a==='document-rename'){ $did=(int)($in['document_id']??0); $title=trim(mb_substr((string)($in['title']??''),0,120)); if($title==='')json(['error'=>'Inserisci un titolo']); $s=$db->prepare('SELECT project_id FROM documents WHERE id=?'); $s->execute([$did]); $pid=$s->fetchColumn(); if(!$pid)json(['error'=>'Documento non trovato'],404); requireProject((int)$pid,$uid,true); $db->prepare('UPDATE documents SET title=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$title,$did]); json(['ok'=>1]); }
 if($a==='document-restore'){ $did=(int)($in['document_id']??0); $rev=(int)($in['rev']??0); $s=$db->prepare('SELECT project_id FROM documents WHERE id=?'); $s->execute([$did]); $pid=$s->fetchColumn(); if(!$pid)json(['error'=>'Documento non trovato'],404); requireProject((int)$pid,$uid,true); $v=$db->prepare('SELECT content FROM document_versions WHERE document_id=? AND rev=?'); $v->execute([$did,$rev]); $content=$v->fetchColumn(); if($content===false)json(['error'=>'Versione non trovata'],404); $l=$db->prepare('SELECT rev FROM document_versions WHERE document_id=? ORDER BY rev DESC LIMIT 1'); $l->execute([$did]); $newRev=(int)$l->fetchColumn()+1; $db->prepare('INSERT INTO document_versions(document_id,rev,hash,content,author_id,author_name) VALUES(?,?,?,?,?,?)')->execute([$did,$newRev,hash('sha256',(string)$content),(string)$content,$uid,(string)$u['name']]); $db->prepare('UPDATE documents SET updated_at=CURRENT_TIMESTAMP WHERE id=?')->execute([$did]); json(['ok'=>1,'rev'=>$newRev]); }
 if($a==='document-delete'){ $did=(int)($in['document_id']??0); $s=$db->prepare('SELECT project_id FROM documents WHERE id=?'); $s->execute([$did]); $pid=$s->fetchColumn(); if(!$pid)json(['error'=>'Documento non trovato'],404); requireProject((int)$pid,$uid,true); $db->prepare('DELETE FROM documents WHERE id=?')->execute([$did]); json(['ok'=>1]); }
}
renderInterface:
?><!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Project Hub</title>
<meta name="theme-color" content="#404fc7">
<link rel="manifest" href="assets/app.webmanifest">
<link rel="apple-touch-icon" href="assets/hub-180.png">
<link rel="icon" href="assets/hub-192.png">
<script defer src="assets/pwa.js?v=1"></script><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet"><link rel="stylesheet" href="assets/style.css?v=36"><link rel="stylesheet" href="assets/workspace.css?v=19"><link rel="stylesheet" href="assets/docs.css?v=2"><link rel="stylesheet" href="assets/mobile.css?v=2"></head><body data-authority="<?= htmlspecialchars($authority, ENT_QUOTES) ?>">
<div id="loginScreen" class="login-screen" hidden>
  <div class="waybill login-box">
    <div class="waybill-head">
      <div class="brand"><span class="brand-stamp">ph</span><span>project<b>hub</b></span></div>
      <span class="waybill-no">project hub</span>
    </div>
    <h1 id="authTitle">Accedi</h1>
    <p class="waybill-sub"><?= $authority ? 'Accesso tramite ' . htmlspecialchars($authority) : 'Tutti i tuoi progetti, su tutte le tue macchine.' ?></p>
    <form id="authForm" novalidate>
      <label id="authNameWrap" hidden>Nome <input id="authName" autocomplete="name"></label>
      <label>Email <input id="authEmail" type="email" required autocomplete="email" placeholder="tu@email.it"></label>
      <label>Password <input id="authPassword" type="password" required minlength="8" autocomplete="current-password"></label>
      <button class="primary" type="submit">Accedi</button>
      <p id="authError" class="auth-error" role="alert"></p>
    </form>
    <button class="auth-switch" id="authSwitch" type="button">Non hai un account? Registrati</button>
  </div>
</div>
<div class="app">
<aside>
  <div class="brand"><span class="brand-stamp">ph</span><span>project<b>hub</b></span></div>
  <nav aria-label="Navigazione principale">
    <button type="button" class="nav active" data-view="overview"><svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1"/><path d="M2 7h12M6 7v6"/></svg> Spazio di lavoro <b id="navCount">0</b></button>
    <button type="button" class="nav" data-view="projects"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5V3h5l2 2h5v8H2z"/></svg> Progetti</button>
    <button type="button" class="nav" data-view="map"><svg viewBox="0 0 16 16"><circle cx="3" cy="4" r="2"/><circle cx="13" cy="4" r="2"/><circle cx="8" cy="12" r="2"/><path d="M5 4h6M4 6l3 4M12 6l-3 4"/></svg> Mappa</button>
    <button type="button" class="nav" data-view="agents"><svg viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="9" rx="2"/><path d="M5 14h6M8 11v3"/></svg> Relays</button>
    <button type="button" class="nav" data-view="ports"><svg viewBox="0 0 16 16"><path d="M5 1.5V5M11 1.5V5M3.5 5h9v4a4.5 4.5 0 0 1-9 0zM8 13.5V15"/></svg> Porte</button>
    <button type="button" class="nav" data-view="aiagents"><svg viewBox="0 0 24 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:19px;height:16px"><g><path d="M8 2h4v4"/><rect x="4" y="6" width="16" height="12" rx="2"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="M9 11v2"/><path d="M15 11v2"/></g></svg> Agenti AI</button>
  </nav>
  <div class="side-bottom">
    <button type="button" class="profile profile-button" id="profileMore"><span class="avatar" id="sideAvatar" aria-hidden="true">–</span><span><strong id="sideName">…</strong><small>Personale</small></span></button>
  </div>
</aside>
<main>
  <header>
    <div class="mobile-brand"><span class="brand-stamp">ph</span> <b>project<b class="accent">hub</b></b></div>
    <div class="crumb">Project Hub <span aria-hidden="true">/</span> <strong id="pageTitle">Panoramica</strong></div>
    <div class="header-actions">
      <button type="button" class="icon-btn" id="notifBtn" title="Notifiche" aria-label="Notifiche"><svg viewBox="0 0 16 16"><path d="M8 2a4 4 0 0 0-4 4c0 4-1.5 5-1.5 5h11S12 10 12 6a4 4 0 0 0-4-4z"/><path d="M6.5 13.5a1.5 1.5 0 0 0 3 0"/></svg><i class="notif-dot" hidden></i></button>
      <button type="button" class="avatar small" id="headerAvatar" aria-label="Personale">–</button>
    </div>
  </header>
  <section class="content">
    <div class="welcome">
      <div><h1 id="greeting">Project Hub</h1><p class="sub" id="fleetLine">Caricamento…</p></div>
      <div class="home-actions"><button type="button" class="secondary" id="quickTaskBtn">Nuovo task</button><button type="button" class="primary" id="newBtn">Nuovo progetto</button></div>
    </div>

    <div class="section-head">

      <div class="tools">
        <div class="search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg><input id="search" placeholder="Cerca…" aria-label="Cerca per nome, task, repository o percorso"></div>
        <select id="projectSort" aria-label="Ordina progetti"><option value="stamp">Più recenti</option><option value="name">Nome</option><option value="colli">Task aperti</option></select>
        <details class="filters"><summary aria-label="Filtri" title="Filtri"><svg class="filter-symbol" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/></svg><span>Filtri</span></summary><div class="filter-panel"><label>Stato<select id="filter"><option value="all">Tutti gli stati</option><option value="active">In corso</option><option value="paused">In pausa</option><option value="completed">Completati</option></select></label></div></details>

      </div>
    </div>
    <div id="projectGrid" class="manifest-host"></div>

    <section id="listPage" class="project-page" aria-label="Elenco completo"></section>
    <section id="adminPage" class="project-page" aria-label="Amministrazione"><button type="button" class="back-button" onclick="activateView('overview')">← Torna allo spazio di lavoro</button><div class="settings-heading"><div><h1>Amministrazione</h1><p class="sub">Gestisci utenti e accesso al sito.</p></div><button type="button" class="primary settings-action" id="adminCreate">Nuovo utente</button></div><div id="adminUsers"></div></section>
    <section id="accountPage" class="project-page" aria-label="Account"><button type="button" class="back-button" id="accountBack">← Torna allo spazio di lavoro</button><div class="settings-heading"><div><h1>Personale</h1><p class="sub">Profilo, sicurezza e preferenze personali.</p></div><span class="account-identity" id="accountIdentity"></span></div><div class="account-layout"><section class="account-section"><h2>Profilo</h2><button type="button" class="secondary" hidden id="installHub">Installa Project Hub</button><p hidden id="installGuide" class="sub">Per installare Project Hub, apri Condividi e scegli “Aggiungi alla schermata Home”.</p><form id="accountForm"><label>Nome<input id="accountName" required maxlength="120" autocomplete="name"></label><label>Email<input id="accountEmail" type="email" disabled></label><button class="primary">Salva nome</button></form></section><section class="account-section"><h2>Password</h2><p>Per gli account con accesso tramite password.</p><form id="passwordForm"><label>Password attuale<input id="currentPassword" type="password" required autocomplete="current-password"></label><label>Nuova password<input id="newPassword" type="password" required minlength="8" autocomplete="new-password"></label><label>Conferma nuova password<input id="confirmPassword" type="password" required minlength="8" autocomplete="new-password"></label><button class="secondary">Cambia password</button></form></section><section class="account-section"><h2>Preferenze</h2><button type="button" class="secondary" id="adminButton" hidden>Amministrazione utenti</button> <button type="button" class="secondary" id="themeToggle">Tema chiaro</button> <button type="button" class="secondary" id="logoutBtn">Esci</button></section></div></section>
    <section id="detailModal" class="project-page" aria-label="Dettaglio progetto"><button type="button" id="detailClose" class="back-button">← Torna alla vista precedente</button><div id="detail"></div></section>
    <section id="docModal" class="project-page doc-page" aria-label="Documentazione progetto"></section>
  </section>
</main>
</div>
<div class="modal-wrap" id="modal"><div class="modal waybill" role="dialog" aria-modal="true" aria-labelledby="modalTitle">
  <button type="button" class="close" id="close" aria-label="Chiudi">×</button>
  <div class="waybill-head"><h2 id="modalTitle">Nuovo progetto</h2><span class="waybill-no" id="modalNo">nuovo</span></div>
  <form id="projectForm">
    <input type="hidden" id="projectId">
    <label>Nome progetto <input id="name" required placeholder="es. Portfolio personale"></label>
    <label>Descrizione <textarea id="description" placeholder="Di cosa ti stai occupando?"></textarea></label>
    <div class="row">
      <label>Stato<select id="status"><option value="active">In corso</option><option value="paused">In pausa</option><option value="completed">Completato</option></select></label>
      <label>Provider<select id="provider"><option>GitHub</option><option>Gitea</option><option>GitLab</option></select></label>
    </div>
    <label>URL repository <input id="repo_url" type="url" placeholder="https://github.com/..."></label>
    <div id="gitPreview" class="git-preview" hidden></div>
    <div class="form-actions"><button type="button" class="secondary" id="cancel">Annulla</button><button class="primary">Salva progetto</button></div>
  </form>
</div></div>
<script src="assets/workspace.js?v=20"></script><script src="assets/force-map.js?v=3"></script><script src="assets/controls.js?v=3"></script><script src="assets/app.js?v=44"></script><script src="assets/docs.js?v=3"></script></body></html>
