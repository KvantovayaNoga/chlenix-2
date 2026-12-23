#!/usr/bin/env bash
# Интеграционная RBAC-матрица: каждая роль против каждого чувствительного эндпоинта.
# Ожидания соответствуют матрице прав в apps/backend/src/core.ts.
# Запуск: BASE=http://localhost:4100 ./tests/rbac-matrix.sh
set -u
BASE="${BASE:-http://localhost:4100}"
PASS=0; FAIL=0
declare -A TOK
login() { # $1=email
  TOK[$1]=$(curl -s -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' \
    -d "{\"email\":\"$1\",\"password\":\"Test12345!\"}" | python3 -c "import sys,json;print(json.load(sys.stdin).get('token',''))")
}
for r in admin hr_specialist sysadmin materially_responsible viewer; do login "$r@test.local"; done

check() { # $1=desc $2=role $3=method $4=path $5..=expected codes
  local desc="$1" role="$2" method="$3" path="$4"; shift 4
  local code
  code=$(curl -s -o /dev/null -w "%{http_code}" -X "$method" "$BASE$path" \
    -H "Authorization: Bearer ${TOK[$role@test.local]}" -H 'Content-Type: application/json' \
    ${BODY:+-d "$BODY"})
  for exp in "$@"; do
    if [ "$code" = "$exp" ]; then PASS=$((PASS+1)); echo "ok   [$code] $desc ($role)"; return; fi
  done
  FAIL=$((FAIL+1)); echo "FAIL [got $code, want $*] $desc ($role)"
}

ORG="11111111-1111-1111-1111-111111111111"
EQPC="f1000000-0000-0000-0000-000000000001"; EQSRV="f1000000-0000-0000-0000-000000000002"
EMPV="e1000000-0000-0000-0000-000000000001"; DCID="b1000000-0000-0000-0000-000000000001"
BRANCH="c1000000-0000-0000-0000-000000000001"
DEPTPOS=$(curl -s "$BASE/api/positions" -H "Authorization: Bearer ${TOK[admin@test.local]}" | python3 -c "import sys,json;d=json.load(sys.stdin);d=d if isinstance(d,list) else d.get('data',[]);print(d[0]['id'] if d else '')")
DEPTID=$(curl -s "$BASE/api/departments" -H "Authorization: Bearer ${TOK[admin@test.local]}" | python3 -c "import sys,json;d=json.load(sys.stdin);d=d if isinstance(d,list) else d.get('data',[]);print(d[0]['id'] if d else '')")
# Уникальные суффиксы, чтобы тест был переиспользуемым (409 не путаем с RBAC)
SUF="$RANDOM$RANDOM"

echo "== ЧТЕНИЕ: общая информация доступна всем =="
for r in admin hr_specialist sysadmin materially_responsible viewer; do
  check "GET employees"        "$r" GET /api/employees            200
  check "GET organizations"    "$r" GET /api/organizations        200
  check "GET departments"      "$r" GET /api/departments          200
  check "GET positions"        "$r" GET /api/positions            200
  check "GET data-centers"     "$r" GET /api/data-centers         200
  check "GET virtual-machines" "$r" GET /api/virtual-machines     200
done
check "GET users (admin only)" admin GET /api/users 200
for r in hr_specialist sysadmin materially_responsible viewer; do
  check "GET users forbidden" "$r" GET /api/users 403
done
check "GET audit (admin only)" admin GET /api/audit-logs 200
for r in hr_specialist sysadmin materially_responsible viewer; do
  check "GET audit forbidden" "$r" GET /api/audit-logs 403
done
check "GET mail settings (admin)" admin GET /api/settings/mail 200
for r in hr_specialist sysadmin materially_responsible viewer; do
  check "GET mail settings forbidden" "$r" GET /api/settings/mail 403
done

echo "== Оборудование: видимость карточек =="
check "GET list own PC visible to viewer" viewer GET "/api/equipment?assignedTo=$EMPV" 200
check "GET my PC detail (viewer owns it)" viewer GET "/api/equipment/$EQPC" 200
check "GET server detail denied viewer"   viewer GET "/api/equipment/$EQSRV" 403
check "GET server detail denied MOL-ish(viewer n/a)" hr_specialist GET "/api/equipment/$EQSRV" 200
check "GET equipment detail sysadmin"     sysadmin GET "/api/equipment/$EQSRV" 200

echo "== Запись: сотрудники (admin+HR) =="
BODY='{"lastName":"Тест","firstName":"Авто-'$SUF'","positionId":"'$DEPTPOS'","departmentId":"'$DEPTID'","organizationId":"'$ORG'"}'
check "POST employee allowed"  hr_specialist POST /api/employees 201 200
check "POST employee denied"   sysadmin POST /api/employees 403
check "POST employee denied"   materially_responsible POST /api/employees 403
check "POST employee denied"   viewer POST /api/employees 403
check "DELETE employee denied" sysadmin DELETE "/api/employees/$EMPV" 403
check "DELETE employee denied" viewer DELETE "/api/employees/$EMPV" 403

echo "== Запись: оборудование =="
BODY='{"inventoryNumber":"ИНВ-AU-'$SUF'-1","serialNumber":"SN-AU-'$SUF'-1","name":"ПК авто-тест","category":"computer","branchId":"'$BRANCH'","organizationId":"'$ORG'"}'
check "POST equipment admin"       admin POST /api/equipment 201 200
check "POST equipment denied HR"   hr_specialist POST /api/equipment 403
check "POST equipment office denied sysadmin" sysadmin POST /api/equipment 403
BODY='{"serverRole":"hypervisor_host","inventoryNumber":"ИНВ-AU-'$SUF'-2","serialNumber":"SN-AU-'$SUF'-2","name":"Сервер авто","category":"server","branchId":"'$BRANCH'","organizationId":"'$ORG'"}'
check "POST infra equipment sysadmin" sysadmin POST /api/equipment 201 200
BODY='{"notes":"правка"}'
check "PUT equipment denied viewer" viewer PUT "/api/equipment/$EQPC" 403
check "PUT equipment denied sysadmin(office)" sysadmin PUT "/api/equipment/$EQPC" 403
check "PUT equipment denied MOL" materially_responsible PUT "/api/equipment/$EQPC" 403
check "PUT equipment allowed HR" hr_specialist PUT "/api/equipment/$EQPC" 200
check "DELETE equipment denied HR" hr_specialist DELETE "/api/equipment/$EQPC" 403
check "DELETE equipment denied MOL" materially_responsible DELETE "/api/equipment/$EQPC" 403

echo "== Assign/unassign (admin, HR, МОЛ) =="
BODY='{"employeeId":"'$EMPV'"}'
check "assign allowed MOL" materially_responsible POST "/api/equipment/$EQPC/assign" 200 201
check "unassign allowed MOL" materially_responsible POST "/api/equipment/$EQPC/unassign" 200 201
# восстанавливаем закрепление: viewer должен видеть карточку своего ПК (проверка выше — до этого блока)
check "re-assign allowed MOL" materially_responsible POST "/api/equipment/$EQPC/assign" 200 201
check "assign denied sysadmin" sysadmin POST "/api/equipment/$EQPC/assign" 403
check "assign denied viewer" viewer POST "/api/equipment/$EQPC/assign" 403

echo "== Виртуализация (admin+sysadmin) =="
BODY='{"name":"vm-autotest-'$SUF'","hostname":"vm-'$SUF'.test.local","hostServerId":"'$EQSRV'","organizationId":"'$ORG'"}'
check "POST VM sysadmin" sysadmin POST /api/virtual-machines 201 200
check "POST VM denied HR" hr_specialist POST /api/virtual-machines 403
check "POST VM denied viewer" viewer POST /api/virtual-machines 403
check "POST VM denied MOL" materially_responsible POST /api/virtual-machines 403

echo "== Справочники (canEditDirectory) =="
BODY='{"name":"Отдел автотест '$SUF'","organizationId":"'$ORG'"}'
check "POST department HR"   hr_specialist POST /api/departments 201 200
check "POST department denied sysadmin" sysadmin POST /api/departments 403
check "POST department denied viewer" viewer POST /api/departments 403
BODY='{"name":"ЦОД автотест '$SUF'","owner":"ООО Тест","organizationId":"'$ORG'"}'
check "POST datacenter sysadmin" sysadmin POST /api/data-centers 201 200
check "POST datacenter denied HR" hr_specialist POST /api/data-centers 403
check "DELETE datacenter denied viewer" viewer DELETE "/api/data-centers/$DCID" 403

echo "== Пользователи и организации (admin) =="
BODY='{"fullName":"Авто Юзер","email":"autotest-'$RANDOM'@test.local","password":"Auto12345!","role":"viewer","organizationId":"'$ORG'"}'
check "POST user admin" admin POST /api/users 201 200
for r in hr_specialist sysadmin materially_responsible viewer; do
  check "POST user denied" "$r" POST /api/users 403
done
check "DELETE org denied HR" hr_specialist DELETE "/api/organizations/$ORG" 403
check "PUT settings mail denied sysadmin" sysadmin PUT /api/settings/mail 403

echo "== Аноним =="
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/employees"); [ "$code" = 401 ] && { PASS=$((PASS+1)); echo "ok   [401] anon GET employees"; } || { FAIL=$((FAIL+1)); echo "FAIL [got $code] anon GET employees"; }

echo "=============================="
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
