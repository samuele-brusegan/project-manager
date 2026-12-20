<?php
// Only the operator can choose the upstream. Never follow redirects with credentials.
if (!isset($authority)) { http_response_code(404); exit; }
function authorityError(string $message, int $status = 502): never {
    http_response_code($status);
    header('Content-Type: application/json');
    echo json_encode(['error' => $message]);
    exit;
}
if (!preg_match('~^https://[a-z0-9.-]+(?::[0-9]+)?$~iD', $authority)) {
    authorityError('Configurazione del server di autorità non valida.', 503);
}
if (!isset($_GET['api'])) return;
header('Cache-Control: no-store');
if (isset($_SERVER['HTTP_X_PROJECT_HUB_PROXY'])) authorityError('Ciclo tra server di autorità.', 508);
$method = $_SERVER['REQUEST_METHOD'];
if (!in_array($method, ['GET','POST'], true)) authorityError('Metodo non consentito', 405);
$action = $_GET['api'];
if (!is_string($action)) authorityError('Richiesta non valida', 400);
$cookie = 'HubAuthority_' . substr(hash('sha256', $authority), 0, 16);
$headers = ['X-Project-Hub-Proxy: 1', 'Content-Type: application/json'];
foreach (['X-CSRF-Token' => $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '',
          'Authorization' => $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''] as $name => $value) {
    if ($value !== '' && !preg_match('/[\r\n]/', $value)) $headers[] = "$name: $value";
}
$session = $_COOKIE[$cookie] ?? '';
if (is_string($session) && preg_match('/^[a-zA-Z0-9,-]+$/D', $session)) $headers[] = "Cookie: PHPSESSID=$session";
$ch = curl_init($authority . '/?api=' . rawurlencode($action));
curl_setopt_array($ch, [
    CURLOPT_HTTPHEADER => $headers, CURLOPT_RETURNTRANSFER => true,
    CURLOPT_CONNECTTIMEOUT => 6, CURLOPT_TIMEOUT => 60,
    CURLOPT_HEADERFUNCTION => static function ($ch, $line) use ($cookie, $secureSession) {
        if (preg_match('/^Set-Cookie:\s*PHPSESSID=([a-zA-Z0-9,-]*);/i', $line, $match)) {
            $expires = preg_match('/Max-Age=(\d+)/i', $line, $age) ? time() + (int)$age[1] : 0;
            setcookie($cookie, $match[1], ['path'=>'/', 'httponly'=>true, 'secure'=>$secureSession,
                'samesite'=>'Lax', 'expires'=>$expires]);
        }
        return strlen($line);
    },
]);
if ($method === 'POST') curl_setopt($ch, CURLOPT_POSTFIELDS, file_get_contents('php://input'));
$result = curl_exec($ch);
$status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
$type = strtolower(trim(explode(';', (string)curl_getinfo($ch, CURLINFO_CONTENT_TYPE))[0]));
if ($result === false || ($status >= 300 && $status < 400) ||
    ($type !== 'application/json' && !($type === 'text/plain' && in_array($action, ['agent-install','agent-source','relay-install','relay-source','relay-kit','relay-file'], true)))) {
    authorityError('Server di autorità non disponibile o risposta non valida.');
}
http_response_code($status);
header("Content-Type: $type; charset=utf-8");
echo $result;
exit;
