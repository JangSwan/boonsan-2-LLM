#!/usr/bin/env bash
# 유형별 대기열 인출(비평 QAS1 제안)을 켜고 끈다. 시연에서 "비평 반영 전 → 후"를 차례로 보일 때 쓴다.
#   scripts/cloud/typed-pull.sh off   # 비평 반영 전: 한 줄 대기열 (도착 순서대로)
#   scripts/cloud/typed-pull.sh on    # 비평 반영 후: 짧은 줄과 긴 줄
# broker 2대만 다시 뜬다(대기열이 비워진다). GPU 서버는 건드리지 않는다.
# 다시 뜬 직후의 첫 측정은 흔들릴 수 있어(트러블슈팅 R8), 워커가 다시 붙는 것을 확인한 뒤 측정한다.
source "$(dirname "$0")/lib.sh"
require_env
case "${1:-}" in
  on)  env_set BROKER_TYPED_PULL true ;;
  off) env_set BROKER_TYPED_PULL false ;;
  *) echo "사용법: $0 on|off" >&2; exit 1 ;;
esac
compose up -d
echo "유형별 인출: $(env_get BROKER_TYPED_PULL). broker가 다시 뜨는 중입니다."
for _ in $(seq 1 60); do
  if curl -sf -m 2 http://localhost:8081/actuator/health | grep -q UP; then break; fi
  sleep 1
done
sleep 5
"$(dirname "$0")/status.sh" || true
echo "운영자 화면(QAS 검증 · 실시간)의 '유형별 인출' 표시가 바뀌었는지 확인한 뒤 부하를 거세요."
