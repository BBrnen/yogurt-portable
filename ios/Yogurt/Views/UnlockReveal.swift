import SwiftUI

@MainActor @Observable
final class UnlockRevealState {
    var began: Date?
}

/// The real lock cover, released only after its window has hidden.
struct UnlockReveal: View {
    let state: UnlockRevealState
    let finished: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 120, paused: state.began == nil)) { tick in
            let elapsed = state.began.map { tick.date.timeIntervalSince($0) } ?? 0
            let frame = UnlockMotion.frame(elapsed: elapsed, reduceMotion: reduceMotion)
            UnlockRevealSurface(progress: frame.progress)
                .opacity(frame.opacity)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(S.unlockReason)
        .accessibilityAddTraits(.isModal)
        .sensoryFeedback(.impact(weight: .light), trigger: state.began != nil)
        .task(id: state.began) {
            guard state.began != nil else { return }
            do { try await Task.sleep(for: .seconds(reduceMotion ? UnlockMotion.fade : UnlockMotion.duration)) }
            catch { return }
            finished()
        }
        .onChange(of: reduceMotion) { _, _ in
            if state.began != nil { finished() }
        }
    }
}

struct UnlockRevealSurface: View {
    let progress: Double

    var body: some View {
        GeometryReader { viewport in
            LaunchCover()
                .frame(width: viewport.size.width, height: viewport.size.height)
                .offset(y: UnlockMotion.fall(progress, height: viewport.size.height))
                .mask(UnlockEdge(progress: progress))
        }
        .ignoresSafeArea()
    }
}

enum UnlockMotion {
    static let duration = 0.54
    static let fade = 0.2

    static func frame(elapsed: Double, reduceMotion: Bool) -> (progress: Double, opacity: Double) {
        let progress = min(1, max(0, elapsed / (reduceMotion ? fade : duration)))
        return (reduceMotion ? 0 : progress, reduceMotion ? 1 - progress : 1)
    }

    static func fall(_ progress: Double, height: CGFloat) -> CGFloat {
        pow(min(1, max(0, progress)), 2) * (height * 1.22 + 1)
    }
}

struct UnlockEdge: Shape {
    let progress: Double

    func path(in rect: CGRect) -> Path {
        let fall = UnlockMotion.fall(progress, height: rect.height)
        let depth = rect.height * 0.22 * min(1, max(0, progress) * 6)
        func point(_ x: CGFloat, _ height: CGFloat) -> CGPoint {
            // Keep the cut inside the translated cover so no invented color fills an overhang.
            CGPoint(x: rect.minX + x * rect.width, y: rect.minY + fall + (1 - height) * depth)
        }
        var path = Path()
        path.move(to: point(0, 0))
        path.addCurve(to: point(0.42, 0.7), control1: point(0.15, 0), control2: point(0.17, 0.7))
        path.addCurve(to: point(1, 0.18), control1: point(0.72, 0.7), control2: point(0.73, 0.05))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY + fall))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY + fall))
        path.closeSubpath()
        return path
    }
}
