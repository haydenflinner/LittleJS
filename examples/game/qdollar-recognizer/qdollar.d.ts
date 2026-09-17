/** Point in q-dollar: x, y, stroke id */
export interface QDPointLike {
	X: number
	Y: number
	ID: number
}
export interface PointConstructor {
	new (x: number, y: number, id: number): QDPointLike
}
export declare const Point: PointConstructor

export declare class PointCloud {
	constructor(name: string, points: QDPointLike[])
}

export interface QDResultLike {
	Name: string
	Score: number
	Time: number
}
export declare function Result(name: string, score: number, ms: number): QDResultLike

export interface QDTopMatchLike {
	Name: string
	Score: number
	Distance: number
}

export declare class QDollarRecognizer {
	constructor()
	Recognize(points: QDPointLike[]): QDResultLike
	RecognizeTopK(points: QDPointLike[], k?: number): QDTopMatchLike[]
	GetNormalizedInputPoints(points: QDPointLike[]): QDPointLike[]
	GetTemplatePoints(name: string): QDPointLike[] | null
	AddGesture(name: string, points: QDPointLike[]): number
	DeleteUserGestures(): number
}
