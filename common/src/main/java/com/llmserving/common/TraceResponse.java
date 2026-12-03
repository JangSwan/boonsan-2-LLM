package com.llmserving.common;

/**
 * 요청 1건의 구간 기록 (Web UI → front-gateway TraceController). 시각은 모두 epoch 밀리초이고 아직 지나지 않은 지점은 0이다.
 * 구간은 런타임 뷰의 연결선을 따른다:
 * ① 접수 = enqueuedAt - createdAt, ② 대기열 대기 = pulledAt - enqueuedAt,
 * ③ 워커 처리 = firstTokenAt - pulledAt, ④ 전달 = relayedAt - firstTokenAt, 전체 = relayedAt - createdAt.
 * createdAt·ackAt·relayedAt·doneAt은 Front Gateway 시계, enqueuedAt은 broker 시계, pulledAt·firstTokenAt은 worker 시계다.
 *
 * @param requestId       요청 ID
 * @param versionTag      버전 태그
 * @param inputTokens     입력 토큰 수 (추정)
 * @param createdAt       Front Gateway가 질문을 받은 시각
 * @param ackAt           broker의 적재 응답을 받은 시각 (순번 안내 가능 시점)
 * @param initialPosition 처음 받은 대기 순번
 * @param enqueuedAt      공용 큐에 적재된 시각
 * @param pulledAt        워커가 작업을 받은 시각
 * @param firstTokenAt    워커가 첫 토큰을 내보낸 시각
 * @param relayedAt       Front Gateway가 첫 토큰을 이용자에게 전달한 시각
 * @param doneAt          답변이 끝났거나 실패한 시각
 * @param workerId        처리한 워커 ID (모르면 null)
 * @param engine          추론 엔진 종류 (mock / real, 모르면 null)
 * @param failed          실패로 끝났는지
 * @param updatedAt       이 기록이 마지막으로 바뀐 시각 (증분 조회용)
 */
public record TraceResponse(
        String requestId,
        String versionTag,
        int inputTokens,
        long createdAt,
        long ackAt,
        int initialPosition,
        long enqueuedAt,
        long pulledAt,
        long firstTokenAt,
        long relayedAt,
        long doneAt,
        String workerId,
        String engine,
        boolean failed,
        long updatedAt) {
}
