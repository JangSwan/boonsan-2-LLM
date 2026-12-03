package com.llmserving.common;

/**
 * lease 1건 응답. pull 결과의 원소이자 renew 응답이다.
 *
 * @param leaseId   lease ID (UUID)
 * @param requestId 요청 ID
 * @param workerId  lease를 가진 워커 ID
 * @param expiresAt 만료 시각 (epoch 밀리초)
 * @param request   점유한 작업 본문 (renew 응답에서는 null)
 * @param epoch     발급·갱신한 주 브로커의 epoch (sd5 fencing)
 * @param enqueuedAt 작업이 공용 큐에 적재된 시각 (epoch 밀리초, broker 시계). 구간 계측용이며 모르면 0
 */
public record LeaseResponse(
        String leaseId,
        String requestId,
        String workerId,
        long expiresAt,
        Request request,
        long epoch,
        long enqueuedAt) {

    /** 적재 시각을 싣지 않는 응답 (renew, 시험 대역). */
    public LeaseResponse(String leaseId, String requestId, String workerId, long expiresAt, Request request,
                         long epoch) {
        this(leaseId, requestId, workerId, expiresAt, request, epoch, 0L);
    }
}
