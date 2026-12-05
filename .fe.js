const fs=require('fs');const f='E:/noja-car/host/lib/errors.php';let s=fs.readFileSync(f,'utf8');
const rep=(a,b)=>{if(!s.includes(a))throw new Error('missing '+a.slice(0,50));s=s.replace(a,()=>b)};
rep("    $s = preg_replace('~(?<![\w])(?:authorization|bearer|x-radyab-key|token|key|pass(?:word)?|secret|cookie|phpsessid)\b\s*[=:]?\s*[^\s,;]{3,}~iu', '[محرمانه]', $s) ?? $s;",
    "    $s = preg_replace('~(?<![\w])(?:(?:authorization|bearer)\s+[^\s,;]{3,}|(?:x-radyab-key|token|key|pass(?:word)?|secret|cookie|phpsessid)\s*[=:]\s*[^\s,;]+)~iu', '[محرمانه]', $s) ?? $s;");
rep("    $s = preg_replace('~\b(?=[A-Za-z_-]*\d)(?=[0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,40}\b~', '[شناسه]', $s) ?? $s;",
    "    $s = preg_replace('~\b(?=\w*\d)(?=\w*[A-Za-z])[\w-]{8,40}\b~', '[شناسه]', $s) ?? $s;");
rep("    try { db()->exec('CREATE UNIQUE INDEX radyab_errors_fp ON radyab_errors (fp)'); } catch (Throwable $e) { /* already there */ }",
    "    try { db()->exec('CREATE UNIQUE INDEX ' . ($sqlite ? 'IF NOT EXISTS ' : '') . 'radyab_errors_fp ON radyab_errors (fp)'); } catch (Throwable $e) { /* already there */ }");
fs.writeFileSync(f,s);
