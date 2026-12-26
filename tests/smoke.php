<?php
declare(strict_types=1);

$root = dirname(__DIR__);
$required = [
    $root . '/index.php' => ['CREATE TABLE IF NOT EXISTS project_members', 'CREATE TABLE IF NOT EXISTS project_links', 'validGitPath', 'gitServiceRequest', 'GIT_SERVICE_URL', 'githubInfo', 'projectLink', 'update-location', "a==='notifications", "a==='delete-task", "a==='project-link", "a==='remove-project-link", 'due_date', 'priority', 'requireCsrf', 'session_regenerate_id', 'login_attempts', 'Content-Security-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'HTTP_X_FORWARDED_PROTO', 'random_bytes(12)', 'gitPathAllowed', 'http://127.0.0.1:*', 'GITHUB_TOKEN_OWNERS', 'ALLOW_REGISTRATION', 'agent-version', 'oidc_sub', 'email_verified', 'document_versions', "a==='documents'", "a==='document'", "a==='document-create'", "a==='document-save'", "a==='document-tag'", "a==='document-rename'", "a==='document-restore'", "a==='document-delete'", "a==='relay-project-create'", "a==='relay-expose'", 'expose_paths', 'validExposablePath'],
    $root . '/assets/workspace.js' => ['renderHome', 'agendaRow', 'projectTile', 'repoAttentionEntries', 'repoAttentionSection'],
    $root . '/assets/app.js' => ['shareProject', 'refreshNotifications', 'github-info', 'editLocation', 'update-location', 'remove-location', 'detailModal', 'newTaskPriority', 'mobile-nav', 'notification-panel', 'renderMap', 'editTask', 'deleteTask', 'faviconMarkup', 'addProjectLink', 'removeProjectLink', 'X-CSRF-Token', 'startLocalRelay', 'applyLocalRelay', 'loadDocList', 'docList', 'newProjectDoc', 'openProjectDocs'],
    $root . '/assets/controls.js' => ['git-tree', 'historyGraph', 'personalPage', 'contextmenu', 'setAlwaysLive'],
    $root . '/assets/docs.js' => ['document-save', 'document-tag', 'document-restore', 'toastui-editor-all.min.js', 'docModal', 'openProjectDoc', 'renderVersions'],
    $root . '/assets/docs.css' => ['doc-readonly', 'callout-nota', 'doc-ver'],
];
$failed = [];
foreach ($required as $file => $needles) {
    $contents = file_get_contents($file);
    foreach ($needles as $needle) {
        if (strpos($contents, $needle) === false) $failed[] = basename($file) . ': manca ' . $needle;
    }
}
$lint = shell_exec('php -l ' . escapeshellarg($root . '/index.php') . ' 2>&1');
if (!str_contains((string)$lint, 'No syntax errors detected')) $failed[] = 'index.php non supera php -l';
if ($failed) { fwrite(STDERR, implode(PHP_EOL, $failed) . PHP_EOL); exit(1); }
echo "Project Hub smoke check: OK\n";
