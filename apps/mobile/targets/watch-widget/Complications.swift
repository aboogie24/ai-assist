import SwiftUI
import WidgetKit

// The watch-face complications: how much is due today and what comes next, in the circle, corner, rectangle and
// one-line shapes. Tapping one opens the watch app. The view is the one the phone's lock screen widgets use.

struct TasksComplication: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "NefWatchTasks", provider: TasksProvider()) { entry in
      AccessoryTasksView(entry: entry).containerBackground(.clear, for: .widget)
    }
    .configurationDisplayName("Tasks")
    .description("How much is due today, and what comes next.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
  }
}

@main
struct NefertitiComplications: WidgetBundle {
  var body: some Widget {
    TasksComplication()
  }
}
